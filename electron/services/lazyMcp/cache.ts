import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { GroupStdioTransport } from './groupStdioTransport';
import { devlog } from '../devlog';

export type StdioEntry = { command: string; args?: string[]; env?: Record<string, string> };
export type ListMethod = 'tools/list' | 'prompts/list' | 'resources/list' | 'resources/templates/list';
export interface CachedServer {
  initialize: {
    protocolVersion: string;
    capabilities: Record<string, unknown>;
    serverInfo: { name: string; version: string };
    instructions?: string;
  };
  lists: Partial<Record<ListMethod, unknown>>;
}

// Passthrough: each list's items live under a method-specific key.
const ListResultSchema = z.object({ nextCursor: z.string().optional() }).passthrough();

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** Env values are hashed, never stored; the key changes when they do. */
export function cacheKeyFor(entry: StdioEntry): string {
  const env = entry.env ?? {};
  const keys = Object.keys(env).sort();
  const valuesHash = sha(JSON.stringify(keys.map((k) => env[k])));
  return sha(JSON.stringify([entry.command, entry.args ?? [], keys, valuesHash])).slice(0, 16);
}

/** The server's env: the session's spawn env with the entry's own env on top (undefined values dropped). */
export function childEnv(base: Record<string, string | undefined>, entryEnv: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined) out[k] = v;
  return Object.assign(out, entryEnv ?? {});
}

const fileFor = (dir: string, key: string) => path.join(dir, `${key}.json`);

export function readCache(dir: string, key: string): CachedServer | null {
  try {
    const data = JSON.parse(fs.readFileSync(fileFor(dir, key), 'utf8'));
    if (!data || typeof data !== 'object' || !data.initialize || typeof data.initialize !== 'object'
      || typeof data.initialize.protocolVersion !== 'string' || !data.lists || typeof data.lists !== 'object') return null;
    return data as CachedServer;
  } catch {
    return null;
  }
}

export function writeCache(dir: string, key: string, data: CachedServer): void {
  fs.mkdirSync(dir, { recursive: true });
  const target = fileFor(dir, key);
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, target);
}

const LIST_KEY: Record<ListMethod, string> = {
  'tools/list': 'tools',
  'prompts/list': 'prompts',
  'resources/list': 'resources',
  'resources/templates/list': 'resourceTemplates',
};

/** Follows nextCursor and returns one merged page, so the cache answers a whole list in a single response. */
async function fetchAllPages(client: Client, method: ListMethod): Promise<unknown> {
  const key = LIST_KEY[method];
  const items: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await client.request({ method, params: cursor ? { cursor } : {} } as any, ListResultSchema) as Record<string, unknown>;
    items.push(...((page[key] as unknown[] | undefined) ?? []));
    cursor = typeof page.nextCursor === 'string' && !seen.has(page.nextCursor) ? page.nextCursor : undefined;
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { [key]: items };
}

export async function fetchServerSnapshot(client: Client): Promise<CachedServer> {
  const caps = (client.getServerCapabilities() ?? {}) as Record<string, unknown>;
  const info = client.getServerVersion();
  const initialize: CachedServer['initialize'] = {
    protocolVersion: '',
    capabilities: caps,
    serverInfo: { name: info?.name ?? '', version: info?.version ?? '' },
  };
  const instructions = client.getInstructions();
  if (instructions !== undefined) initialize.instructions = instructions;
  const lists: CachedServer['lists'] = {};
  const methods: ListMethod[] = [];
  if (caps.tools) methods.push('tools/list');
  if (caps.prompts) methods.push('prompts/list');
  if (caps.resources) methods.push('resources/list', 'resources/templates/list');
  for (const method of methods) {
    // A server may advertise a capability yet not implement every list (MethodNotFound): skip just that one.
    try {
      lists[method] = await fetchAllPages(client, method);
    } catch (err) {
      // Anything but MethodNotFound (crash, timeout, internal error) must fail the probe, not cache a partial server.
      if (!(err instanceof McpError && err.code === ErrorCode.MethodNotFound)) throw err;
    }
  }
  return { initialize, lists };
}

const inflight = new Map<string, Promise<CachedServer | null>>();

/**
 * Starts the server once to fill its cache. `baseEnv` is the env the server runs on
 * (SAI's spawn env, not scope-tagged: one probe may serve several chats); it never
 * affects the cache key.
 */
export function ensureProbe(
  dir: string,
  entry: StdioEntry,
  cwd: string,
  timeoutMs = 30_000,
  baseEnv: Record<string, string | undefined> = process.env,
): Promise<CachedServer | null> {
  const key = cacheKeyFor(entry);
  const existing = inflight.get(key);
  if (existing) return existing;
  const p = runProbe(dir, key, entry, cwd, timeoutMs, baseEnv).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function runProbe(
  dir: string, key: string, entry: StdioEntry, cwd: string, timeoutMs: number, baseEnv: Record<string, string | undefined>,
): Promise<CachedServer | null> {
  const started = Date.now();
  let transport: GroupStdioTransport | null = null;
  let timer: NodeJS.Timeout | undefined;
  try {
    transport = new GroupStdioTransport({
      command: entry.command,
      args: entry.args,
      env: childEnv(baseEnv, entry.env),
      cwd,
    });
    // Client doesn't expose the negotiated version; it hands it to the transport after initialize.
    let negotiated = '';
    transport.setProtocolVersion = (v: string) => { negotiated = v; };
    const client = new Client({ name: 'sai-lazy-probe', version: '1' });
    const work = (async () => {
      await client.connect(transport!);
      const snap = await fetchServerSnapshot(client);
      snap.initialize.protocolVersion = negotiated;
      return snap;
    })();
    work.catch(() => {}); // a late rejection after timeout must not be unhandled
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`probe timed out after ${timeoutMs}ms`)), timeoutMs);
    });
    const snap = await Promise.race([work, timeout]);
    writeCache(dir, key, snap);
    devlog('lazyMcp', 'probe', { key, command: entry.command, ms: Date.now() - started, tools: Array.isArray((snap.lists['tools/list'] as any)?.tools) ? (snap.lists['tools/list'] as any).tools.length : 0 });
    return snap;
  } catch (err) {
    devlog('lazyMcp', 'probeFailed', { key, command: entry.command, ms: Date.now() - started, error: err instanceof Error ? err.message : String(err) });
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    try { await transport?.close(); } catch { /* ignore */ }
  }
}
