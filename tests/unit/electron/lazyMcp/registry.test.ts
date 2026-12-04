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

function setup(probe: any = vi.fn(async () => null)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmcp-reg-'));
  tmpDirs.push(dir);
  const log = path.join(dir, 'spawn.log');
  const registry = new LazyMcpRegistry({ cacheDir: dir, probe });
  registries.push(registry);
  const entry = (extra: string[] = []): StdioEntry => ({ command: process.execPath, args: [FIXTURE, ...extra], env: { FAKE_TOOLS: 'echo', FAKE_SPAWN_LOG: log } });
  const seed = (e: StdioEntry) => fs.writeFileSync(path.join(dir, `${cacheKeyFor(e)}.json`), JSON.stringify(cacheFor()));
  const ctx = (scopeKey = 'k1', over: Record<string, unknown> = {}) => ({
    scopeKey, projectPath: '/p', scope: scopeKey, cwd: dir, alwaysRunning: new Set<string>(), enabled: true, ...over,
  });
  const spawns = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length : 0);
  return { dir, registry, entry, seed, ctx, spawns, probe };
}

async function callThrough(cfg: any) {
  const [s, c] = InMemoryTransport.createLinkedPair();
  await cfg.instance.connect(s);
  const client = new Client({ name: 't', version: '1' });
  await client.connect(c);
  clients.push(client);
  return client.callTool({ name: 'echo', arguments: { x: 1 } });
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
    const { registry, entry, seed, ctx, spawns } = setup();
    const e1 = entry(); seed(e1);
    const e2 = entry(['--v2']); seed(e2);
    const o1: any = registry.lazify(ctx(), { a: e1 });
    await callThrough(o1.a);
    expect(registry.lazyStates('/p', 'k1').a).toBe('running');
    const o2: any = registry.lazify(ctx(), { a: e2 });
    await vi.waitFor(() => expect(spawns()).toBe(1));
    await callThrough(o2.a);
    expect(spawns()).toBe(2);
    expect(registry.lazyStates('/p', 'k1')).toEqual({ a: 'running' });
  });

  it('stops proxies whose names disappear', async () => {
    const { registry, entry, seed, ctx } = setup();
    const e = entry(); seed(e);
    const o1: any = registry.lazify(ctx(), { a: e });
    await callThrough(o1.a);
    registry.lazify(ctx(), {});
    expect(registry.lazyStates('/p', 'k1')).toEqual({});
  });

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
    expect(lazyBlockedByPolicy(() => ({ model: 'x' }), '/home/u')).toBe(false);
    expect(lazyBlockedByPolicy(() => { throw new Error('ENOENT'); }, '/home/u')).toBe(false);
  });
});
