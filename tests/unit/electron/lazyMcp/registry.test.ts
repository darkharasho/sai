// @vitest-environment node
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

vi.mock('../../../../electron/services/devlog', () => ({ devlog: vi.fn() }));

import { LazyMcpRegistry } from '../../../../electron/services/lazyMcp/registry';
import { lazyBlockedByPolicy } from '../../../../electron/services/lazyMcp/eligibility';
import { cacheKeyFor, type CachedServer, type StdioEntry } from '../../../../electron/services/lazyMcp/cache';

const FIXTURE = path.resolve(__dirname, '../../../fixtures/mcp/fake-mcp-server.mjs');
const tmpDirs: string[] = [];
const registries: LazyMcpRegistry[] = [];
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
  await Promise.all(registries.splice(0).map((r) => r.releaseAll()));
  tmpDirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

const cacheFor = (): CachedServer => ({
  initialize: { protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'fake-mcp', version: '1.0.0' } },
  lists: { 'tools/list': { tools: [{ name: 'echo', description: 'e', inputSchema: { type: 'object', properties: {}, additionalProperties: true } }] } },
});

function setup(probe: any = vi.fn(async () => null), now?: () => number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmcp-reg-'));
  tmpDirs.push(dir);
  const log = path.join(dir, 'spawn.log');
  const registry = new LazyMcpRegistry({ cacheDir: dir, probe, now });
  registries.push(registry);
  const entry = (extra: string[] = []): StdioEntry => ({ command: process.execPath, args: [FIXTURE, ...extra], env: { FAKE_TOOLS: 'echo', FAKE_SPAWN_LOG: log } });
  const seed = (e: StdioEntry) => fs.writeFileSync(path.join(dir, `${cacheKeyFor(e)}.json`), JSON.stringify(cacheFor()));
  const ctx = (scopeKey = 'k1', over: Record<string, unknown> = {}) => ({
    scopeKey, projectPath: '/p', scope: scopeKey, cwd: dir, alwaysRunning: new Set<string>(), enabled: true,
    baseEnv: process.env, probeEnv: process.env, ...over,
  });
  const pids = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => Number(l.split(' ')[1])) : []);
  const spawns = () => pids().length;
  return { dir, registry, entry, seed, ctx, spawns, pids, probe };
}

async function connectTo(cfg: any) {
  const [s, c] = InMemoryTransport.createLinkedPair();
  await cfg.instance.connect(s);
  const client = new Client({ name: 't', version: '1' });
  await client.connect(c);
  clients.push(client);
  return client;
}

async function callThrough(cfg: any) {
  return (await connectTo(cfg)).callTool({ name: 'echo', arguments: { x: 1 } });
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitDead(pid: number, ms = 5000) {
  const deadline = Date.now() + ms;
  while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
}

describe('LazyMcpRegistry', () => {
  it('wraps stdio entries only', () => {
    const { registry, entry, seed, ctx } = setup();
    const e = entry(); seed(e);
    const input = { a: e, b: { type: 'http', url: 'x' }, sai: { type: 'sdk' } };
    const out: any = registry.lazify(ctx(), input);
    expect(out.a.type).toBe('sdk');
    expect(out.b).toBe(input.b);
    expect(out.sai).toBe(input.sai);
  });

  it('respects mcpAlwaysRunning, special names and disabled flag', () => {
    const { registry, entry, seed, ctx } = setup();
    const e = entry(); seed(e);
    const input = { a: e, 'claude-in-chrome': e, 'computer-use': e, sai: e };
    const out: any = registry.lazify(ctx('k1', { alwaysRunning: new Set(['a']) }), input);
    expect(out.a).toBe(e);
    expect(out['claude-in-chrome']).toBe(e);
    expect(out['computer-use']).toBe(e);
    expect(out.sai).toBe(e);
    const off: any = registry.lazify(ctx('k2', { enabled: false }), { x: e });
    expect(off.x).toBe(e);
  });

  it('passes through servers that still contain ${...} placeholders (the CLI expands those)', () => {
    const { registry, entry, seed, ctx, probe } = setup();
    const withEnv: StdioEntry = { ...entry(), env: { API_KEY: '${API_KEY}' } }; seed(withEnv);
    const withArg: StdioEntry = { ...entry(['--token=${TOKEN:-x}']) }; seed(withArg);
    const withCmd: StdioEntry = { command: '${HOME}/bin/srv' }; seed(withCmd);
    const out: any = registry.lazify(ctx(), { a: withEnv, b: withArg, c: withCmd });
    expect(out.a).toBe(withEnv);
    expect(out.b).toBe(withArg);
    expect(out.c).toBe(withCmd);
    expect(probe).not.toHaveBeenCalled();
  });

  it('cache miss passes through and probes once', () => {
    const { registry, entry, ctx, probe } = setup();
    const e = entry();
    const out: any = registry.lazify(ctx(), { a: e });
    expect(out.a).toBe(e);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls[0][1]).toBe(e);
  });

  it('reuses the scope proxy across lazify calls', async () => {
    const { registry, entry, seed, ctx, spawns } = setup();
    const e = entry(); seed(e);
    const o1: any = registry.lazify(ctx(), { a: e });
    await callThrough(o1.a);
    const o2: any = registry.lazify(ctx(), { a: e });
    await callThrough(o2.a);
    expect(spawns()).toBe(1);
    expect(registry.lazyStates('/p', 'k1')).toEqual({ a: 'running' });
  });

  it('replaces the proxy when the command changes', async () => {
    const { registry, entry, seed, ctx, spawns, pids } = setup();
    const e1 = entry(); seed(e1);
    const e2 = entry(['--v2']); seed(e2);
    const o1: any = registry.lazify(ctx(), { a: e1 });
    const oldClient = await connectTo(o1.a);
    await oldClient.callTool({ name: 'echo', arguments: {} });
    expect(registry.lazyStates('/p', 'k1').a).toBe('running');
    const [oldPid] = pids();
    const o2: any = registry.lazify(ctx(), { a: e2 });
    expect(await waitDead(oldPid)).toBe(true); // the old proxy was stopped
    await expect(oldClient.callTool({ name: 'echo', arguments: {} })).rejects.toThrow(/was released/);
    await callThrough(o2.a);
    expect(spawns()).toBe(2);
    expect(registry.lazyStates('/p', 'k1')).toEqual({ a: 'running' });
  });

  it('stops proxies whose names disappear', async () => {
    const { registry, entry, seed, ctx, pids } = setup();
    const e = entry(); seed(e);
    const o1: any = registry.lazify(ctx(), { a: e });
    const oldClient = await connectTo(o1.a);
    await oldClient.callTool({ name: 'echo', arguments: {} });
    const [oldPid] = pids();
    registry.lazify(ctx(), {});
    expect(registry.lazyStates('/p', 'k1')).toEqual({});
    expect(await waitDead(oldPid)).toBe(true);
    await expect(oldClient.callTool({ name: 'echo', arguments: {} })).rejects.toThrow(/was released/);
  });

  it('replaces the proxy when the session cwd changes', async () => {
    const { dir, registry, entry, seed, ctx, spawns, pids } = setup();
    const e = entry(); seed(e);
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'lmcp-cwd-'));
    tmpDirs.push(other);
    const o1: any = registry.lazify(ctx('k1', { cwd: dir }), { a: e });
    await callThrough(o1.a);
    const [oldPid] = pids();
    const o2: any = registry.lazify(ctx('k1', { cwd: other }), { a: e });
    expect(await waitDead(oldPid)).toBe(true);
    await callThrough(o2.a);
    expect(spawns()).toBe(2);
    // Same cwd again: reused.
    const o3: any = registry.lazify(ctx('k1', { cwd: other }), { a: e });
    await callThrough(o3.a);
    expect(spawns()).toBe(2);
  });

  it('backs off re-probing a server whose probe failed', async () => {
    let t = 1_000_000;
    const probe = vi.fn(async () => null);
    const { registry, entry, ctx } = setup(probe, () => t);
    const e = entry();
    registry.lazify(ctx('k1'), { a: e });
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    registry.lazify(ctx('k2'), { a: e });
    expect(probe).toHaveBeenCalledTimes(1);
    t += 9 * 60_000;
    registry.lazify(ctx('k3'), { a: e });
    expect(probe).toHaveBeenCalledTimes(1);
    t += 2 * 60_000;
    registry.lazify(ctx('k4'), { a: e });
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('passes the probe env to the probe; the cache key ignores base and probe env', async () => {
    const probe = vi.fn(async () => null);
    const { registry, entry, seed, ctx } = setup(probe);
    const plain = entry(); seed(plain);
    const unseeded: StdioEntry = { ...entry(), args: [...entry().args!, '--unseeded'] };
    const probeEnv = { PATH: process.env.PATH, PROBE: '1' };
    const baseEnv = { ...process.env, FROM_BASE: 'yes' };
    const out: any = registry.lazify(ctx('k1', { baseEnv, probeEnv }), { a: plain, b: unseeded });
    expect(out.a.type).toBe('sdk'); // cache hit despite the new env
    expect(probe).toHaveBeenCalledTimes(1);
    expect((probe.mock.calls[0] as any[])[1]).toBe(unseeded);
    expect((probe.mock.calls[0] as any[])[4]).toBe(probeEnv);
  });

  it('hands the scope-tagged base env to the child', async () => {
    const { registry, dir, seed, ctx } = setup();
    const log = path.join(dir, 'spawn-env.log');
    const e: StdioEntry = { command: process.execPath, args: [FIXTURE], env: { FAKE_TOOLS: 'env', FAKE_SPAWN_LOG: log } };
    seed(e);
    const out: any = registry.lazify(ctx('k1', { baseEnv: { ...process.env, SAI_TEST_TAG: 'tagged' } }), { a: e });
    const client = await connectTo(out.a);
    const res: any = await client.callTool({ name: 'env', arguments: { key: 'SAI_TEST_TAG' } });
    expect(res.content[0].text).toBe('tagged');
  });

  it.skipIf(process.platform === 'win32')('hasLiveChildren stays true and settled() waits until released children are gone', async () => {
    const { registry, dir, seed, ctx } = setup();
    const pidfile = path.join(dir, 'gc.pid');
    const e: StdioEntry = { command: process.execPath, args: [FIXTURE], env: { FAKE_TOOLS: 'echo', FAKE_GRANDCHILD_PIDFILE: pidfile, FAKE_GRANDCHILD_IGNORE_TERM: '1' } };
    seed(e);
    const out: any = registry.lazify(ctx(), { a: e });
    await callThrough(out.a);
    await vi.waitFor(() => expect(fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').length > 0).toBe(true));
    const gc = Number(fs.readFileSync(pidfile, 'utf8'));
    void registry.releaseAll(); // like SdkBackend.destroy(): not awaited
    expect(registry.hasLiveChildren()).toBe(true);
    await registry.settled();
    expect(alive(gc)).toBe(false);
    expect(registry.hasLiveChildren()).toBe(false);
  }, 10_000);

  it.skipIf(process.platform === 'win32')('a removed proxy\'s stop is tracked until its child is gone', async () => {
    const { registry, dir, seed, ctx } = setup();
    const pidfile = path.join(dir, 'gc.pid');
    const e: StdioEntry = { command: process.execPath, args: [FIXTURE], env: { FAKE_TOOLS: 'echo', FAKE_GRANDCHILD_PIDFILE: pidfile, FAKE_GRANDCHILD_IGNORE_TERM: '1' } };
    seed(e);
    const out: any = registry.lazify(ctx(), { a: e });
    await callThrough(out.a);
    await vi.waitFor(() => expect(fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').length > 0).toBe(true));
    const gc = Number(fs.readFileSync(pidfile, 'utf8'));
    registry.lazify(ctx(), {});
    expect(registry.hasLiveChildren()).toBe(true);
    await registry.settled();
    expect(alive(gc)).toBe(false);
  }, 10_000);

  it('separate scopes get separate children', async () => {
    const { registry, entry, seed, ctx, spawns } = setup();
    const e = entry(); seed(e);
    const a: any = registry.lazify(ctx('k1'), { a: e });
    const b: any = registry.lazify(ctx('k2'), { a: e });
    await callThrough(a.a);
    await callThrough(b.a);
    expect(spawns()).toBe(2);
    await registry.releaseScope('k1');
    expect(registry.lazyStates('/p', 'k1')).toEqual({});
    const b2: any = registry.lazify(ctx('k2'), { a: e });
    const res: any = await callThrough(b2.a);
    expect(res.content[0].text).toBe('{"x":1}');
    expect(spawns()).toBe(2);
  });

  it('releaseProject stops every scope of the project, matching symlinked spellings', async () => {
    const { dir, registry, entry, seed, ctx } = setup();
    const e = entry(); seed(e);
    const real = fs.mkdtempSync(path.join(os.tmpdir(), 'lmcp-proj-'));
    tmpDirs.push(real);
    const link = path.join(dir, 'proj-link');
    fs.symlinkSync(real, link);
    const a: any = registry.lazify(ctx('k1', { projectPath: real }), { a: e });
    const b: any = registry.lazify(ctx('k2', { projectPath: link }), { a: e });
    const other: any = registry.lazify(ctx('k3', { projectPath: '/elsewhere' }), { a: e });
    await callThrough(a.a);
    await callThrough(b.a);
    await callThrough(other.a);
    await registry.releaseProject(real);
    expect(registry.lazyStates(real, 'k1')).toEqual({});
    expect(registry.lazyStates(link, 'k2')).toEqual({});
    expect(registry.lazyStates('/elsewhere', 'k3')).toEqual({ a: 'running' });
  });

  it('hasLiveChildren is false when nothing runs and true while a child is up', async () => {
    const { registry, entry, seed, ctx } = setup();
    const e = entry(); seed(e);
    expect(registry.hasLiveChildren()).toBe(false);
    const o: any = registry.lazify(ctx(), { a: e });
    expect(registry.hasLiveChildren()).toBe(false); // asleep
    await callThrough(o.a);
    expect(registry.hasLiveChildren()).toBe(true);
    await registry.releaseAll();
    expect(registry.hasLiveChildren()).toBe(false);
  });

  it('restart returns false for non-lazy servers and true otherwise', async () => {
    const { registry, entry, seed, ctx } = setup();
    const e = entry(); seed(e);
    const o: any = registry.lazify(ctx(), { a: e });
    await callThrough(o.a);
    expect(await registry.restart('/p', 'k1', 'nope')).toBe(false);
    expect(await registry.restart('/p', 'k1', 'a')).toBe(true);
    expect(registry.lazyStates('/p', 'k1').a).toBe('sleeping');
  });

  it('pushes state changes through setOnState with project and scope', async () => {
    const { registry, entry, seed, ctx } = setup();
    const cb = vi.fn();
    registry.setOnState(cb);
    const e = entry(); seed(e);
    const o: any = registry.lazify(ctx(), { a: e });
    await callThrough(o.a);
    expect(cb).toHaveBeenCalledWith('/p', 'k1', 'a', 'running');
  });
});

describe('lazyBlockedByPolicy', () => {
  const managed = '/etc/claude-code/managed-settings.json';
  it('is true for allowedMcpServers in the managed file', () => {
    const read = (p: string) => { if (p === managed) return { allowedMcpServers: [] }; throw new Error('ENOENT'); };
    expect(lazyBlockedByPolicy(read, '/home/u')).toBe(true);
  });
  it('is true for deniedMcpServers in user settings', () => {
    const read = (p: string) => { if (p === '/home/u/.claude/settings.json') return { deniedMcpServers: [{ serverName: 'x' }] }; throw new Error('ENOENT'); };
    expect(lazyBlockedByPolicy(read, '/home/u')).toBe(true);
  });
  it('is false otherwise', () => {
    const none = { listDir: () => { throw new Error('ENOENT'); }, exists: () => false };
    expect(lazyBlockedByPolicy(() => ({ model: 'x' }), '/home/u', none)).toBe(false);
    expect(lazyBlockedByPolicy(() => { throw new Error('ENOENT'); }, '/home/u', none)).toBe(false);
  });

  const files = (map: Record<string, unknown>) => (p: string) => { if (p in map) return map[p]; throw new Error('ENOENT'); };
  const base = { platform: 'linux' as const, managedPath: '/opt/policy/managed-settings.json', exists: () => false };

  it('reads managed-settings.d/*.json drop-ins beside the managed file', () => {
    const listDir = vi.fn((d: string) => (d === '/opt/policy/managed-settings.d' ? ['10-base.json', '20-mcp.json', 'notes.txt'] : []));
    const read = files({
      '/opt/policy/managed-settings.d/10-base.json': { model: 'x' },
      '/opt/policy/managed-settings.d/20-mcp.json': { allowManagedMcpServersOnly: true },
      '/opt/policy/managed-settings.d/notes.txt': { allowedMcpServers: [] }, // not json: ignored either way
    });
    expect(lazyBlockedByPolicy(read, '/home/u', { ...base, listDir })).toBe(true);
    expect(listDir).toHaveBeenCalledWith('/opt/policy/managed-settings.d');
    const harmless = files({ '/opt/policy/managed-settings.d/10-base.json': { model: 'x' }, '/opt/policy/managed-settings.d/notes.txt': { allowedMcpServers: [] } });
    expect(lazyBlockedByPolicy(harmless, '/home/u', { ...base, listDir })).toBe(false);
  });

  it('reads server-managed remote-settings.json and policy-limits.json', () => {
    const noDir = { ...base, listDir: () => [] };
    expect(lazyBlockedByPolicy(files({ '/home/u/.claude/remote-settings.json': { deniedMcpServers: [] } }), '/home/u', noDir)).toBe(true);
    expect(lazyBlockedByPolicy(files({ '/home/u/.claude/policy-limits.json': { allowedMcpServers: [] } }), '/home/u', noDir)).toBe(true);
  });

  it('finds the keys nested inside a wrapper object', () => {
    const noDir = { ...base, listDir: () => [] };
    expect(lazyBlockedByPolicy(files({ '/home/u/.claude/remote-settings.json': { settings: { allowedMcpServers: [] } } }), '/home/u', noDir)).toBe(true);
  });

  it('macOS: an MDM profile for Claude Code turns lazy off (not parsed: fail closed)', () => {
    const plist = '/Library/Managed Preferences/com.anthropic.claudecode.plist';
    const userPlist = '/Library/Managed Preferences/u/com.anthropic.claudecode.plist';
    const mac = { platform: 'darwin' as const, managedPath: '/x/managed-settings.json', listDir: () => [], username: 'u' };
    const none = () => { throw new Error('ENOENT'); };
    expect(lazyBlockedByPolicy(none, '/Users/u', { ...mac, exists: (p: string) => p === plist })).toBe(true);
    expect(lazyBlockedByPolicy(none, '/Users/u', { ...mac, exists: (p: string) => p === userPlist })).toBe(true);
    expect(lazyBlockedByPolicy(none, '/Users/u', { ...mac, exists: () => false })).toBe(false);
  });
});
