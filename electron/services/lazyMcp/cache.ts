import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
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

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** Env values are hashed, never stored; the key changes when they do. */
export function cacheKeyFor(entry: StdioEntry): string {
  const env = entry.env ?? {};
  const keys = Object.keys(env).sort();
  const valuesHash = sha(JSON.stringify(keys.map((k) => env[k])));
  return sha(JSON.stringify([entry.command, entry.args ?? [], keys, valuesHash])).slice(0, 16);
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
  if (caps.tools) lists['tools/list'] = await client.listTools();
  if (caps.prompts) lists['prompts/list'] = await client.listPrompts();
  if (caps.resources) {
    lists['resources/list'] = await client.listResources();
    lists['resources/templates/list'] = await client.listResourceTemplates();
  }
  return { initialize, lists };
}

const inflight = new Map<string, Promise<CachedServer | null>>();

export function ensureProbe(dir: string, entry: StdioEntry, cwd: string, timeoutMs = 30_000): Promise<CachedServer | null> {
  const key = cacheKeyFor(entry);
  const existing = inflight.get(key);
  if (existing) return existing;
  const p = runProbe(dir, key, entry, cwd, timeoutMs).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function runProbe(dir: string, key: string, entry: StdioEntry, cwd: string, timeoutMs: number): Promise<CachedServer | null> {
  const started = Date.now();
  let transport: GroupStdioTransport | null = null;
  let timer: NodeJS.Timeout | undefined;
  try {
    transport = new GroupStdioTransport({
      command: entry.command,
      args: entry.args,
      env: { ...(process.env as Record<string, string>), ...(entry.env ?? {}) },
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
