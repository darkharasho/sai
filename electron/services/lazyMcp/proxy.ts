import { pathToFileURL } from 'node:url';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ErrorCode,
  ListRootsRequestSchema,
  McpError,
  ResultSchema,
  type JSONRPCRequest,
  type Notification,
  type Progress,
} from '@modelcontextprotocol/sdk/types.js';
import { GroupStdioTransport } from './groupStdioTransport';
import { cacheKeyFor, childEnv, fetchServerSnapshot, writeCache, type CachedServer, type ListMethod, type StdioEntry } from './cache';
import { devlog } from '../devlog';

export type LazyState = 'sleeping' | 'starting' | 'running';

export interface LazyMcpProxyOptions {
  name: string;
  entry: StdioEntry;
  cwd: string;
  /** The session's spawn env (scope-tagged); the entry's env goes on top. */
  baseEnv: Record<string, string | undefined>;
  cache: CachedServer;
  cacheDir: string;
  idleMs?: number;
  startTimeoutMs?: number;
  onState?: (s: LazyState) => void;
  /** Called with every child close (stop, idle stop, failed start, exit sweep); resolves once the group is gone. */
  onClosing?: (closing: Promise<void>) => void;
}

/** Stops after which this proxy belongs to no session: it must never start a child again. */
const DISPOSING_REASONS = new Set(['teardown', 'removed', 'replaced']);

const LIST_METHODS: ListMethod[] = ['tools/list', 'prompts/list', 'resources/list', 'resources/templates/list'];
const LIST_CAPABILITY: Record<ListMethod, string> = {
  'tools/list': 'tools',
  'prompts/list': 'prompts',
  'resources/list': 'resources',
  'resources/templates/list': 'resources',
};
const LIST_CHANGED: Record<ListMethod, string> = {
  'tools/list': 'notifications/tools/list_changed',
  'prompts/list': 'notifications/prompts/list_changed',
  'resources/list': 'notifications/resources/list_changed',
  'resources/templates/list': 'notifications/resources/list_changed',
};
const CHILD_LIST_CHANGED = new Set(Object.values(LIST_CHANGED));
/** Child notifications passed through to every session as-is. */
const FORWARDED = new Set(['notifications/message', 'notifications/resources/updated']);
// Forwarded calls have no proxy-side deadline (the CLI enforces its own); setTimeout's max.
const NO_TIMEOUT = 2_147_483_647;

/** One running (or starting) child. A new one is made for every start so late events from an old child are ignored. */
interface Generation {
  client: Client;
  transport: GroupStdioTransport;
  ready: boolean;
  starting: Promise<Generation> | null;
  protocolVersion: string;
  /** Set once the child is gone or being stopped; in-flight calls reject with it. */
  closedError: Error | null;
  abort: (err: Error) => void;
}

/** Strips McpError's "MCP error <code>: " prefix so the session sees the child's own code and message, not a doubled prefix. */
function passThroughError(err: unknown): Error {
  if (err instanceof McpError) {
    const e = new Error(err.message.replace(/^MCP error -?\d+: /, '')) as Error & { code: number; data?: unknown };
    e.code = err.code;
    if (err.data !== undefined) e.data = err.data;
    return e;
  }
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Stands in for one stdio MCP server inside an SDK session: lists come from the
 * cache, the real server is started on the first other request and stopped when idle.
 */
export class LazyMcpProxy {
  readonly fingerprint: string;
  private cache: CachedServer;
  private readonly idleMs: number;
  private readonly startTimeoutMs: number;
  private readonly instances = new Set<McpServer>();
  private gen: Generation | null = null;
  private inFlight = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private refreshChain: Promise<void> = Promise.resolve();
  private _state: LazyState = 'sleeping';
  /** Child closes still in flight (stop() with no child waits on these). */
  private readonly closes = new Set<Promise<void>>();
  private disposed = false;

  constructor(private readonly opts: LazyMcpProxyOptions) {
    this.fingerprint = cacheKeyFor(opts.entry);
    this.cache = opts.cache;
    this.idleMs = opts.idleMs ?? 600_000;
    this.startTimeoutMs = opts.startTimeoutMs ?? 60_000;
  }

  get state(): LazyState {
    return this._state;
  }

  get cwd(): string {
    return this.opts.cwd;
  }

  /** A fresh in-process server per call (one per SDK session); all of them share this proxy's child. */
  createInstance(): McpSdkServerConfigWithInstance {
    const init = this.cache.initialize;
    const capabilities: Record<string, unknown> = { ...init.capabilities };
    // The proxy emits list_changed itself (after refreshing the cache), so advertise it.
    for (const cap of ['tools', 'prompts', 'resources']) {
      if (capabilities[cap]) capabilities[cap] = { ...(capabilities[cap] as object), listChanged: true };
    }
    const mcp = new McpServer(
      { name: init.serverInfo.name || this.opts.name, version: init.serverInfo.version || '0.0.0' },
      { capabilities, ...(init.instructions !== undefined ? { instructions: init.instructions } : {}) },
    );
    mcp.server.fallbackRequestHandler = (request, extra) => this.handleRequest(request, extra) as any;
    mcp.server.onclose = () => { this.instances.delete(mcp); };
    this.instances.add(mcp);
    return { type: 'sdk', name: this.opts.name, instance: mcp };
  }

  /**
   * Stops the child (if any) and resolves once every in-flight close of this
   * proxy is done — so a second stop during an idle stop still waits for it.
   * 'teardown' / 'removed' / 'replaced' also dispose the proxy.
   */
  async stop(reason: string): Promise<void> {
    if (DISPOSING_REASONS.has(reason)) this.disposed = true;
    const gen = this.gen;
    if (gen) {
      this.gen = null;
      this.clearIdle();
      gen.closedError ??= new Error(`MCP server stopped: ${reason}`);
      gen.abort(new Error(`stopped (${reason})`));
      devlog('lazyMcp', reason === 'idle' ? 'idleStop' : 'teardown', { name: this.opts.name, reason, pid: gen.transport.pid });
      this.setState('sleeping');
      this.closeTransport(gen.transport);
    }
    await Promise.all([...this.closes]);
  }

  /** Close a child's transport, tracked until the group is gone and reported through onClosing. */
  private closeTransport(transport: GroupStdioTransport): Promise<void> {
    const closing = transport.close();
    if (!this.closes.has(closing)) {
      this.closes.add(closing);
      closing.finally(() => this.closes.delete(closing)).catch(() => {});
      this.opts.onClosing?.(closing);
    }
    return closing;
  }

  /** Stops the child; the next request starts a fresh one. */
  async restart(): Promise<void> {
    await this.stop('restart');
  }

  private setState(s: LazyState): void {
    if (this._state === s) return;
    this._state = s;
    this.opts.onState?.(s);
  }

  private async handleRequest(request: JSONRPCRequest, extra: { signal: AbortSignal; sendNotification: (n: any) => Promise<void> }): Promise<unknown> {
    const method = request.method as ListMethod;
    if (LIST_METHODS.includes(method)) return this.answerList(method, request.params);
    // A still-connected instance of a released proxy: starting a child here would leave it unowned.
    if (this.disposed) throw new McpError(ErrorCode.InternalError, `${this.opts.name} was released; start a new session`);
    this.inFlight++;
    this.clearIdle();
    let gen: Generation | null = null;
    try {
      gen = await this.ensureStarted();
      const params = { ...(request.params ?? {}) } as Record<string, any>;
      const progressToken = params._meta?.progressToken;
      if (params._meta) {
        const { progressToken: _drop, ...meta } = params._meta;
        if (Object.keys(meta).length) params._meta = meta; else delete params._meta;
      }
      const onprogress = progressToken === undefined ? undefined : (p: Progress) => {
        extra.sendNotification({ method: 'notifications/progress', params: { ...p, progressToken } }).catch(() => {});
      };
      return await gen.client.request({ method, params } as any, ResultSchema, { signal: extra.signal, onprogress, timeout: NO_TIMEOUT });
    } catch (err) {
      if (gen?.closedError) throw gen.closedError;
      throw passThroughError(err);
    } finally {
      this.inFlight--;
      if (this.inFlight === 0 && this.gen?.ready) this.armIdle();
    }
  }

  private answerList(method: ListMethod, params: unknown): unknown {
    const caps = this.cache.initialize.capabilities;
    const list = this.cache.lists[method];
    if (!caps[LIST_CAPABILITY[method]] || list === undefined) throw new McpError(ErrorCode.MethodNotFound, `Method not found: ${method}`);
    // Cached lists are one merged page, so there is never a cursor to continue from.
    if ((params as { cursor?: unknown } | undefined)?.cursor !== undefined) throw new McpError(ErrorCode.InvalidParams, 'Invalid cursor');
    return list;
  }

  private ensureStarted(): Promise<Generation> {
    const current = this.gen;
    if (current?.ready) return Promise.resolve(current);
    if (current?.starting) return current.starting;

    const { name, entry, cwd } = this.opts;
    const started = Date.now();
    const transport = new GroupStdioTransport({
      command: entry.command,
      args: entry.args,
      env: childEnv(this.opts.baseEnv, entry.env),
      cwd,
    });
    const client = new Client({ name: 'sai-lazy-mcp', version: '1' }, { capabilities: { roots: {} } });
    let abort!: (err: Error) => void;
    const aborted = new Promise<never>((_, rej) => { abort = rej; });
    const gen: Generation = { client, transport, ready: false, starting: null, protocolVersion: '', closedError: null, abort };
    // Client doesn't expose the negotiated version; it hands it to the transport after initialize.
    transport.setProtocolVersion = (v: string) => { gen.protocolVersion = v; };
    client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: [{ uri: pathToFileURL(cwd).href }] }));
    client.fallbackNotificationHandler = async (n) => this.onChildNotification(gen, n);
    client.onclose = () => this.onChildClose(gen);

    this.gen = gen;
    this.setState('starting');
    // connect() spawns synchronously, so a stop() from here on always has a process to kill.
    const connecting = client.connect(transport);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error('timed out')), this.startTimeoutMs);
    });
    gen.starting = Promise.race([connecting, timeout, aborted]).then(
      () => {
        gen.ready = true;
        gen.starting = null;
        this.setState('running');
        devlog('lazyMcp', 'start', { name, pid: transport.pid, ms: Date.now() - started });
        this.queueRefresh(gen);
        return gen;
      },
      async (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        gen.closedError ??= new Error(`${name} failed to start: ${msg}`);
        if (this.gen === gen) {
          this.gen = null;
          this.setState('sleeping');
        }
        devlog('lazyMcp', 'startFailed', { name, ms: Date.now() - started, error: msg });
        await this.closeTransport(transport);
        throw new Error(`${name} failed to start: ${msg}`);
      },
    ).finally(() => clearTimeout(timer));
    return gen.starting;
  }

  private onChildClose(gen: Generation): void {
    gen.closedError ??= new Error('MCP server process exited');
    if (this.gen !== gen) return; // stop() or a failed start already handled it
    this.gen = null;
    this.clearIdle();
    devlog('lazyMcp', 'childExit', { name: this.opts.name, pid: gen.transport.pid });
    this.setState('sleeping');
    // The leader is gone; sweep the group in case it left grandchildren behind.
    this.closeTransport(gen.transport);
  }

  private onChildNotification(gen: Generation, n: Notification): void {
    if (this.gen !== gen) return;
    if (CHILD_LIST_CHANGED.has(n.method)) this.queueRefresh(gen);
    else if (FORWARDED.has(n.method)) this.broadcast(n);
  }

  /** Serialised so bursts of list_changed can't write the cache out of order. */
  private queueRefresh(gen: Generation): void {
    this.refreshChain = this.refreshChain.then(() => this.refresh(gen)).catch(() => { /* child went away mid-refresh */ });
  }

  private async refresh(gen: Generation): Promise<void> {
    if (this.gen !== gen) return;
    const snap = await fetchServerSnapshot(gen.client);
    if (this.gen !== gen) return;
    snap.initialize.protocolVersion = gen.protocolVersion || this.cache.initialize.protocolVersion;
    const changed = LIST_METHODS.filter((m) => JSON.stringify(snap.lists[m]) !== JSON.stringify(this.cache.lists[m]));
    const initChanged = JSON.stringify(snap.initialize) !== JSON.stringify(this.cache.initialize);
    if (!changed.length && !initChanged) return;
    this.cache = snap;
    try {
      writeCache(this.opts.cacheDir, this.fingerprint, snap);
    } catch { /* the in-memory cache still serves this proxy */ }
    if (!changed.length) return;
    devlog('lazyMcp', 'listsChanged', { name: this.opts.name, methods: changed });
    for (const method of new Set(changed.map((m) => LIST_CHANGED[m]))) this.broadcast({ method });
  }

  private broadcast(n: Notification): void {
    for (const mcp of this.instances) {
      if (!mcp.isConnected()) continue;
      // Rejects when this instance didn't advertise the matching capability; nothing to tell it then.
      try { mcp.server.notification(n as any).catch(() => {}); } catch { /* same */ }
    }
  }

  private armIdle(): void {
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.inFlight === 0) this.stop('idle').catch(() => {});
    }, this.idleMs);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}
