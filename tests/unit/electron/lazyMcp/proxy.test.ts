// @vitest-environment node
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';

vi.mock('../../../../electron/services/devlog', () => ({ devlog: vi.fn() }));

import { LazyMcpProxy } from '../../../../electron/services/lazyMcp/proxy';
import { cacheKeyFor, readCache, type CachedServer, type StdioEntry } from '../../../../electron/services/lazyMcp/cache';

const FIXTURE = path.resolve(__dirname, '../../../fixtures/mcp/fake-mcp-server.mjs');
const tmpDirs: string[] = [];
const proxies: LazyMcpProxy[] = [];
const clients: Client[] = [];
const mkdir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lmcp-proxy-')); tmpDirs.push(d); return d; };

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
  await Promise.all(proxies.splice(0).map((p) => p.stop('test end')));
  tmpDirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitFor(cond: () => boolean, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  return cond();
}
const waitDead = (pid: number) => waitFor(() => !alive(pid));
const spawnedPids = (log: string) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
  .trim().split('\n').filter(Boolean).map((l) => Number(l.split(' ')[1]));

const tool = (name: string) => ({ name, description: `fake ${name}`, inputSchema: { type: 'object', properties: {}, additionalProperties: true } });
const cacheFor = (tools: string[], instructions?: string): CachedServer => ({
  initialize: {
    protocolVersion: '2025-06-18',
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: 'fake-mcp', version: '1.0.0' },
    ...(instructions ? { instructions } : {}),
  },
  lists: { 'tools/list': { tools: tools.map(tool) } },
});

interface Setup {
  dir: string;
  log: string;
  entry: StdioEntry;
  proxy: LazyMcpProxy;
}

function setup(opts: { tools?: string[]; cacheTools?: string[]; env?: Record<string, string>; baseEnv?: Record<string, string | undefined>; instructions?: string; idleMs?: number; startTimeoutMs?: number; onState?: (s: string) => void; onClosing?: (p: Promise<void>) => void } = {}): Setup {
  const dir = mkdir();
  const log = path.join(dir, 'spawn.log');
  const tools = opts.tools ?? ['echo'];
  const entry: StdioEntry = {
    command: process.execPath,
    args: [FIXTURE],
    env: { FAKE_TOOLS: tools.join(','), FAKE_SPAWN_LOG: log, ...(opts.env ?? {}) },
  };
  const proxy = new LazyMcpProxy({
    name: 'echo-server',
    entry,
    cwd: dir,
    baseEnv: opts.baseEnv ?? process.env,
    cache: cacheFor(opts.cacheTools ?? tools, opts.instructions),
    cacheDir: dir,
    idleMs: opts.idleMs,
    startTimeoutMs: opts.startTimeoutMs,
    onState: opts.onState,
    onClosing: opts.onClosing,
  });
  proxies.push(proxy);
  return { dir, log, entry, proxy };
}

async function connect(proxy: LazyMcpProxy): Promise<Client> {
  const { instance } = proxy.createInstance();
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await instance.connect(serverSide);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientSide);
  clients.push(client);
  return client;
}

const textOf = (res: any) => res.content[0].text as string;

describe('LazyMcpProxy', () => {
  it('answers tools/list from cache without spawning', async () => {
    const { proxy, log } = setup();
    const client = await connect(proxy);
    const res = await client.listTools();
    expect(res.tools.map((t) => t.name)).toEqual(['echo']);
    expect(spawnedPids(log)).toHaveLength(0);
    expect(proxy.state).toBe('sleeping');
  });

  it('initialize carries cached instructions', async () => {
    const { proxy } = setup({ instructions: 'hi' });
    const client = await connect(proxy);
    expect(client.getInstructions()).toBe('hi');
  });

  it('exposes the cache key as fingerprint', () => {
    const { proxy, entry } = setup();
    expect(proxy.fingerprint).toBe(cacheKeyFor(entry));
  });

  it('tools/call starts the child and forwards', async () => {
    const states: string[] = [];
    const { proxy } = setup({ onState: (s) => states.push(s) });
    const client = await connect(proxy);
    const res = await client.callTool({ name: 'echo', arguments: { x: 1 } });
    expect(textOf(res)).toBe('{"x":1}');
    expect(proxy.state).toBe('running');
    expect(states).toEqual(['starting', 'running']);
  });

  it('forwards child errors with their code and message', async () => {
    const { proxy } = setup();
    const client = await connect(proxy);
    await expect(client.callTool({ name: 'nope', arguments: {} })).rejects.toThrow('MCP error -32602: Unknown tool: nope');
  });

  it('concurrent calls share one start', async () => {
    const { proxy, log } = setup();
    const client = await connect(proxy);
    const results = await Promise.all([1, 2, 3].map((i) => client.callTool({ name: 'echo', arguments: { i } })));
    expect(results.map(textOf)).toEqual(['{"i":1}', '{"i":2}', '{"i":3}']);
    expect(spawnedPids(log)).toHaveLength(1);
  });

  it('notifies list_changed when live tools differ', async () => {
    const { proxy, dir, entry } = setup({ tools: ['echo', 'extra'], cacheTools: ['echo'] });
    const client = await connect(proxy);
    const changed = new Promise<void>((resolve) => client.setNotificationHandler(ToolListChangedNotificationSchema, () => resolve()));
    await client.callTool({ name: 'echo', arguments: {} });
    await changed;
    const cached = readCache(dir, cacheKeyFor(entry))!;
    expect((cached.lists['tools/list'] as any).tools.map((t: any) => t.name)).toEqual(['echo', 'extra']);
    expect(cached.initialize.protocolVersion).toBeTruthy();
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['echo', 'extra']);
  });

  it('idle stop', async () => {
    const { proxy, log } = setup({ idleMs: 200 });
    const client = await connect(proxy);
    await client.callTool({ name: 'echo', arguments: {} });
    const [pid] = spawnedPids(log);
    expect(await waitFor(() => proxy.state === 'sleeping', 3000)).toBe(true);
    expect(await waitDead(pid)).toBe(true);
    await client.callTool({ name: 'echo', arguments: {} });
    expect(spawnedPids(log)).toHaveLength(2);
  });

  it('does not idle-stop while a call is in flight', async () => {
    const { proxy } = setup({ tools: ['echo', 'slow'], idleMs: 100 });
    const client = await connect(proxy);
    await client.callTool({ name: 'echo', arguments: {} });
    // The idle timer is armed now; a slow call must disarm it.
    const res = await client.callTool({ name: 'slow', arguments: { ms: 400 } });
    expect(textOf(res)).toBe('slow done');
  });

  it('child crash fails in-flight then restarts', async () => {
    const { proxy, log } = setup({ tools: ['echo', 'crash'] });
    const client = await connect(proxy);
    await expect(client.callTool({ name: 'crash', arguments: {} })).rejects.toThrow('MCP server process exited');
    expect(await waitFor(() => proxy.state === 'sleeping')).toBe(true);
    const res = await client.callTool({ name: 'echo', arguments: { ok: true } });
    expect(textOf(res)).toBe('{"ok":true}');
    expect(spawnedPids(log)).toHaveLength(2);
  });

  it('start timeout', async () => {
    const { proxy, log } = setup({ env: { FAKE_START_DELAY_MS: '2000' }, startTimeoutMs: 200 });
    const client = await connect(proxy);
    await expect(client.callTool({ name: 'echo', arguments: {} })).rejects.toThrow('echo-server failed to start: timed out');
    expect(proxy.state).toBe('sleeping');
    const [pid] = spawnedPids(log);
    expect(pid).toBeGreaterThan(0);
    expect(await waitDead(pid)).toBe(true);
  });

  it('stop during start leaves no process', async () => {
    const pidfile = path.join(mkdir(), 'gc.pid');
    const { proxy } = setup({ env: { FAKE_START_DELAY_MS: '2000', FAKE_GRANDCHILD_PIDFILE: pidfile } });
    const client = await connect(proxy);
    const call = client.callTool({ name: 'echo', arguments: {} });
    call.catch(() => {});
    expect(await waitFor(() => fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').length > 0)).toBe(true);
    expect(proxy.state).toBe('starting');
    await proxy.stop('quit');
    await expect(call).rejects.toThrow(/echo-server failed to start/);
    expect(proxy.state).toBe('sleeping');
    const gc = Number(fs.readFileSync(pidfile, 'utf8'));
    expect(await waitDead(gc)).toBe(true);
  });

  it('answers roots/list with cwd', async () => {
    const { proxy, dir } = setup({ tools: ['roots'], env: { FAKE_ASK_ROOTS: '1' } });
    const client = await connect(proxy);
    const res = await client.callTool({ name: 'roots', arguments: {} });
    expect(textOf(res)).toContain(pathToFileURL(dir).href);
  });

  it('new instance keeps the child', async () => {
    const { proxy, log } = setup();
    const a = await connect(proxy);
    await a.callTool({ name: 'echo', arguments: {} });
    const b = await connect(proxy);
    const res = await b.callTool({ name: 'echo', arguments: { b: 1 } });
    expect(textOf(res)).toBe('{"b":1}');
    expect(spawnedPids(log)).toHaveLength(1);
  });

  it('restart stops the child and the next call starts fresh', async () => {
    const { proxy, log } = setup();
    const client = await connect(proxy);
    await client.callTool({ name: 'echo', arguments: {} });
    const [pid] = spawnedPids(log);
    await proxy.restart();
    expect(proxy.state).toBe('sleeping');
    expect(await waitDead(pid)).toBe(true);
    await client.callTool({ name: 'echo', arguments: {} });
    expect(spawnedPids(log)).toHaveLength(2);
  });

  it('child env is the base env with the entry env on top', async () => {
    const { proxy } = setup({ tools: ['env'], baseEnv: { ...process.env, FROM_BASE: 'base', BOTH: 'base' }, env: { BOTH: 'entry' } });
    const client = await connect(proxy);
    expect(textOf(await client.callTool({ name: 'env', arguments: { key: 'FROM_BASE' } }))).toBe('base');
    expect(textOf(await client.callTool({ name: 'env', arguments: { key: 'BOTH' } }))).toBe('entry');
  });

  it.skipIf(process.platform === 'win32')('a stop during an in-flight idle stop waits for the group to be gone', async () => {
    const pidfile = path.join(mkdir(), 'gc.pid');
    const { proxy } = setup({ env: { FAKE_GRANDCHILD_PIDFILE: pidfile, FAKE_GRANDCHILD_IGNORE_TERM: '1' } });
    const client = await connect(proxy);
    await client.callTool({ name: 'echo', arguments: {} });
    expect(await waitFor(() => fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').length > 0)).toBe(true);
    const gc = Number(fs.readFileSync(pidfile, 'utf8'));
    const idle = proxy.stop('idle');
    await proxy.stop('teardown');
    expect(alive(gc)).toBe(false);
    await idle;
  }, 10_000);

  it('reports every child close through onClosing (stop, idle, child exit)', async () => {
    const closing: Promise<void>[] = [];
    const { proxy } = setup({ tools: ['echo', 'crash'], idleMs: 100, onClosing: (p) => closing.push(p) });
    const client = await connect(proxy);
    await client.callTool({ name: 'echo', arguments: {} });
    expect(await waitFor(() => proxy.state === 'sleeping', 3000)).toBe(true); // idle stop
    expect(closing).toHaveLength(1);
    await expect(client.callTool({ name: 'crash', arguments: {} })).rejects.toThrow();
    expect(await waitFor(() => closing.length === 2)).toBe(true); // child-exit sweep
    await client.callTool({ name: 'echo', arguments: {} });
    await proxy.restart();
    expect(closing).toHaveLength(3);
    await Promise.all(closing);
  });

  for (const reason of ['teardown', 'removed', 'replaced']) {
    it(`after stop('${reason}') requests fail instead of starting an unowned child`, async () => {
      const { proxy, log } = setup();
      const client = await connect(proxy);
      await client.callTool({ name: 'echo', arguments: {} });
      await proxy.stop(reason);
      await expect(client.callTool({ name: 'echo', arguments: {} })).rejects.toThrow('echo-server was released; start a new session');
      expect(spawnedPids(log)).toHaveLength(1);
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['echo']); // lists still served
      expect(proxy.state).toBe('sleeping');
    });
  }

  it('a never-started proxy is disposed by teardown too', async () => {
    const { proxy, log } = setup();
    const client = await connect(proxy);
    await proxy.stop('teardown');
    await expect(client.callTool({ name: 'echo', arguments: {} })).rejects.toThrow(/was released/);
    expect(spawnedPids(log)).toHaveLength(0);
  });

  it('idle and restart stops do not dispose', async () => {
    const { proxy, log } = setup();
    const client = await connect(proxy);
    await client.callTool({ name: 'echo', arguments: {} });
    await proxy.stop('idle');
    await client.callTool({ name: 'echo', arguments: {} });
    await proxy.restart();
    await client.callTool({ name: 'echo', arguments: {} });
    expect(spawnedPids(log)).toHaveLength(3);
  });
});
