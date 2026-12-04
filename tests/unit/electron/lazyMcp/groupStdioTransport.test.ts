// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GroupStdioTransport } from '../../../../electron/services/lazyMcp/groupStdioTransport';

const FIXTURE = path.resolve(__dirname, '../../../fixtures/mcp/fake-mcp-server.mjs');
const tmpDirs: string[] = [];
const open: GroupStdioTransport[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((t) => t.close()));
  tmpDirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

function mk(env: Record<string, string> = {}) {
  const t = new GroupStdioTransport({
    command: process.execPath, args: [FIXTURE], env: { ...process.env as Record<string, string>, ...env },
  });
  open.push(t);
  return t;
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe('GroupStdioTransport', () => {
  it('connects and lists tools', async () => {
    const t = mk();
    const client = new Client({ name: 't', version: '1' });
    await client.connect(t);
    expect((await client.listTools()).tools.map((x) => x.name)).toEqual(['echo']);
    expect(t.pid).toBeTypeOf('number');
    await client.close();
  });

  it.skipIf(process.platform === 'win32')('close kills the whole process group', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gst-'));
    tmpDirs.push(dir);
    const pidfile = path.join(dir, 'grand.pid');
    const t = mk({ FAKE_GRANDCHILD_PIDFILE: pidfile });
    const client = new Client({ name: 't', version: '1' });
    await client.connect(t);
    await new Promise<void>((r) => { const i = setInterval(() => { if (fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8')) { clearInterval(i); r(); } }, 20); });
    const grand = Number(fs.readFileSync(pidfile, 'utf8'));
    expect(alive(grand)).toBe(true);
    await t.close();
    const deadline = Date.now() + 5000;
    while (alive(grand) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(alive(grand)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('close resolves only after a SIGTERM-ignoring grandchild is gone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gst-'));
    tmpDirs.push(dir);
    const pidfile = path.join(dir, 'grand.pid');
    const t = mk({ FAKE_GRANDCHILD_PIDFILE: pidfile, FAKE_GRANDCHILD_IGNORE_TERM: '1' });
    const client = new Client({ name: 't', version: '1' });
    await client.connect(t);
    await new Promise<void>((r) => { const i = setInterval(() => { if (fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8')) { clearInterval(i); r(); } }, 20); });
    const grand = Number(fs.readFileSync(pidfile, 'utf8'));
    expect(alive(grand)).toBe(true);
    const started = Date.now();
    await t.close();
    expect(alive(grand)).toBe(false);
    expect(Date.now() - started).toBeLessThan(4000); // within the quit cap
  }, 10_000);

  it.skipIf(process.platform === 'win32')('a second concurrent close waits for the first to finish', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gst-'));
    tmpDirs.push(dir);
    const pidfile = path.join(dir, 'grand.pid');
    const t = mk({ FAKE_GRANDCHILD_PIDFILE: pidfile, FAKE_GRANDCHILD_IGNORE_TERM: '1' });
    const client = new Client({ name: 't', version: '1' });
    await client.connect(t);
    await new Promise<void>((r) => { const i = setInterval(() => { if (fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8')) { clearInterval(i); r(); } }, 20); });
    const grand = Number(fs.readFileSync(pidfile, 'utf8'));
    const first = t.close();
    const second = t.close();
    await second;
    expect(alive(grand)).toBe(false);
    await first;
  }, 10_000);

  it('onclose fires when the child exits', async () => {
    const t = mk({ FAKE_TOOLS: 'echo,crash' });
    const client = new Client({ name: 't', version: '1' });
    await client.connect(t);
    const prev = t.onclose;
    const closed = new Promise<void>((r) => { t.onclose = () => { prev?.(); r(); }; });
    await client.callTool({ name: 'crash', arguments: {} }).catch(() => {});
    await Promise.race([closed, new Promise((_, rej) => setTimeout(() => rej(new Error('onclose not fired')), 5000))]);
  });
});
