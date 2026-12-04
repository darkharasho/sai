// @vitest-environment node
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../../electron/services/devlog', () => ({ devlog: vi.fn() }));

import { cacheKeyFor, readCache, writeCache, ensureProbe, type StdioEntry } from '../../../../electron/services/lazyMcp/cache';

const FIXTURE = path.resolve(__dirname, '../../../fixtures/mcp/fake-mcp-server.mjs');
const tmpDirs: string[] = [];
const mkdir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lmcp-cache-')); tmpDirs.push(d); return d; };
afterEach(() => { tmpDirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })); });

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitDead(pid: number) {
  const deadline = Date.now() + 5000;
  while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
}
const spawnedPids = (log: string) => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => Number(l.split(' ')[1]));
const fixtureEntry = (env: Record<string, string> = {}): StdioEntry => ({ command: process.execPath, args: [FIXTURE], env });

describe('cacheKeyFor', () => {
  it('ignores env values in the file but not in the key', () => {
    const a = cacheKeyFor({ command: 'x', env: { T: 'a' } });
    const b = cacheKeyFor({ command: 'x', env: { T: 'b' } });
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    const dir = mkdir();
    writeCache(dir, a, { initialize: { protocolVersion: '1', capabilities: {}, serverInfo: { name: 'n', version: '1' } }, lists: {} });
    const text = fs.readFileSync(path.join(dir, `${a}.json`), 'utf8');
    expect(text).not.toContain('"a"');
    expect(text).not.toContain('"b"');
    expect(text).not.toContain('"T"');
    expect(readCache(dir, a)?.initialize.serverInfo.name).toBe('n');
  });

  it('is stable for the same entry and changes with args', () => {
    expect(cacheKeyFor({ command: 'x', args: ['1'] })).toBe(cacheKeyFor({ command: 'x', args: ['1'] }));
    expect(cacheKeyFor({ command: 'x', args: ['1'] })).not.toBe(cacheKeyFor({ command: 'x', args: ['2'] }));
  });

  it('readCache returns null for missing or malformed files', () => {
    const dir = mkdir();
    expect(readCache(dir, 'nope')).toBeNull();
    fs.writeFileSync(path.join(dir, 'bad.json'), '{not json');
    expect(readCache(dir, 'bad')).toBeNull();
    fs.writeFileSync(path.join(dir, 'shape.json'), '{"x":1}');
    expect(readCache(dir, 'shape')).toBeNull();
  });
});

describe('ensureProbe', () => {
  it('fills the cache and leaves no process behind', async () => {
    const dir = mkdir();
    const log = path.join(dir, 'spawn.log');
    const entry = fixtureEntry({ FAKE_INSTRUCTIONS: 'hi', FAKE_SPAWN_LOG: log });
    const res = await ensureProbe(dir, entry, dir);
    expect(res).not.toBeNull();
    const cached = readCache(dir, cacheKeyFor(entry))!;
    expect(cached.initialize.instructions).toBe('hi');
    expect(cached.initialize.protocolVersion).toBeTruthy();
    expect((cached.lists['tools/list'] as any).tools[0].name).toBe('echo');
    for (const pid of spawnedPids(log)) expect(await waitDead(pid)).toBe(true);
  });

  it('concurrent probes share one spawn', async () => {
    const dir = mkdir();
    const log = path.join(dir, 'spawn.log');
    const entry = fixtureEntry({ FAKE_SPAWN_LOG: log });
    const [a, b] = await Promise.all([ensureProbe(dir, entry, dir), ensureProbe(dir, entry, dir)]);
    expect(a).not.toBeNull();
    expect(b).toEqual(a);
    expect(spawnedPids(log)).toHaveLength(1);
  });

  it('timeout returns null, writes nothing, kills the process', async () => {
    const dir = mkdir();
    const log = path.join(dir, 'spawn.log');
    const entry = fixtureEntry({ FAKE_START_DELAY_MS: '2000', FAKE_SPAWN_LOG: log });
    const res = await ensureProbe(dir, entry, dir, 200);
    expect(res).toBeNull();
    expect(fs.existsSync(path.join(dir, `${cacheKeyFor(entry)}.json`))).toBe(false);
    const pids = spawnedPids(log);
    expect(pids.length).toBe(1);
    expect(await waitDead(pids[0])).toBe(true);
  });

  it('keeps the lists that work when one advertised list is unimplemented', async () => {
    const dir = mkdir();
    const entry = fixtureEntry({ FAKE_RESOURCES: '1' });
    expect(await ensureProbe(dir, entry, dir)).not.toBeNull();
    const cached = readCache(dir, cacheKeyFor(entry))!;
    expect((cached.lists['tools/list'] as any).tools[0].name).toBe('echo');
    expect(cached.lists['resources/list']).toEqual({ resources: [] });
    expect('resources/templates/list' in cached.lists).toBe(false);
  });

  it('merges paginated lists into one page', async () => {
    const dir = mkdir();
    const entry = fixtureEntry({ FAKE_TOOLS: 'a,b,c,d,e', FAKE_PAGE_SIZE: '2' });
    expect(await ensureProbe(dir, entry, dir)).not.toBeNull();
    const list = readCache(dir, cacheKeyFor(entry))!.lists['tools/list'] as any;
    expect(list.tools.map((t: any) => t.name)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(list.nextCursor).toBeUndefined();
  });

  it('a list failing with a non-MethodNotFound error fails the probe and writes nothing', async () => {
    const dir = mkdir();
    const entry = fixtureEntry({ FAKE_TOOLS_LIST_ERROR: '1' });
    expect(await ensureProbe(dir, entry, dir)).toBeNull();
    expect(fs.existsSync(path.join(dir, `${cacheKeyFor(entry)}.json`))).toBe(false);
  });

  it('runs the probe on the given base env, entry env on top, without changing the key', async () => {
    const dir = mkdir();
    const entry = fixtureEntry({ FAKE_TOOLS: 'echo' });
    const base = { ...process.env, FAKE_INSTRUCTIONS: 'from-base', FAKE_TOOLS: 'ignored' };
    expect(await ensureProbe(dir, entry, dir, 30_000, base)).not.toBeNull();
    const cached = readCache(dir, cacheKeyFor(entry))!;
    expect(cached.initialize.instructions).toBe('from-base');
    expect((cached.lists['tools/list'] as any).tools.map((t: any) => t.name)).toEqual(['echo']);
  });
});

