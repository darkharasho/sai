import fs from 'node:fs';
import path from 'node:path';
import { ensureProbe, cacheKeyFor, readCache } from './cache';
import { isLazyEligible } from './eligibility';
import { LazyMcpProxy, type LazyState } from './proxy';
import { devlog } from '../devlog';

/** /home vs /var/home (symlinked home) must compare equal: realpath, else the resolved spelling. */
function canonicalPath(p: string): string {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

export type LazyStateCallback = (projectPath: string, scope: string, name: string, s: LazyState) => void;

export interface LazifyContext {
  scopeKey: string;
  projectPath: string;
  scope: string;
  cwd: string;
  alwaysRunning: ReadonlySet<string>;
  enabled: boolean;
}

interface ScopeEntry {
  projectPath: string;
  scope: string;
  proxies: Map<string, LazyMcpProxy>;
}

/** Owns one LazyMcpProxy per (chat scope, server); proxies survive session respawns and die with the scope. */
export class LazyMcpRegistry {
  private readonly scopes = new Map<string, ScopeEntry>();
  private onState: LazyStateCallback | undefined;
  private readonly cacheDir: string;
  private readonly probe: typeof ensureProbe;

  constructor(opts: { cacheDir: string; onState?: LazyStateCallback; probe?: typeof ensureProbe }) {
    this.cacheDir = opts.cacheDir;
    this.onState = opts.onState;
    this.probe = opts.probe ?? ensureProbe;
  }

  setOnState(cb: LazyStateCallback | null): void {
    this.onState = cb ?? undefined;
  }

  lazify(ctx: LazifyContext, servers: Record<string, unknown>): Record<string, unknown> {
    let scope = this.scopes.get(ctx.scopeKey);
    if (!scope) {
      scope = { projectPath: ctx.projectPath, scope: ctx.scope, proxies: new Map() };
      this.scopes.set(ctx.scopeKey, scope);
    }
    const held = scope.proxies;
    const out: Record<string, unknown> = { ...servers };
    const kept = new Set<string>();

    if (ctx.enabled) {
      for (const [name, entry] of Object.entries(servers)) {
        if (!isLazyEligible(name, entry, ctx.alwaysRunning)) continue;
        const key = cacheKeyFor(entry);
        const cache = readCache(this.cacheDir, key);
        if (!cache) {
          devlog('lazyMcp', 'cacheMiss', { name, key });
          this.probe(this.cacheDir, entry, ctx.cwd).catch(() => {});
          continue;
        }
        devlog('lazyMcp', 'cacheHit', { name, key });
        let proxy = held.get(name);
        if (proxy && proxy.fingerprint !== key) {
          proxy.stop('replaced').catch(() => {});
          held.delete(name);
          proxy = undefined;
        }
        if (!proxy) {
          const { projectPath, scope: scopeName } = scope;
          proxy = new LazyMcpProxy({
            name,
            entry,
            cwd: ctx.cwd,
            cache,
            cacheDir: this.cacheDir,
            onState: (s) => this.onState?.(projectPath, scopeName, name, s),
          });
          held.set(name, proxy);
        }
        kept.add(name);
        out[name] = proxy.createInstance();
      }
    }

    for (const [name, proxy] of [...held]) {
      if (kept.has(name)) continue;
      held.delete(name);
      proxy.stop(name in servers ? 'replaced' : 'removed').catch(() => {});
    }
    return out;
  }

  async releaseScope(scopeKey: string): Promise<void> {
    const scope = this.scopes.get(scopeKey);
    if (!scope) return;
    this.scopes.delete(scopeKey);
    await Promise.all([...scope.proxies.values()].map((p) => p.stop('teardown').catch(() => {})));
  }

  async releaseAll(): Promise<void> {
    await Promise.all([...this.scopes.keys()].map((k) => this.releaseScope(k)));
  }

  /** Release every scope of a workspace — including scopes whose SDK session is already gone. */
  async releaseProject(projectPath: string): Promise<void> {
    const target = canonicalPath(projectPath);
    const keys = [...this.scopes].filter(([, s]) => canonicalPath(s.projectPath) === target).map(([k]) => k);
    await Promise.all(keys.map((k) => this.releaseScope(k)));
  }

  /** True while any proxy has a child starting or running (quit waits only then). */
  hasLiveChildren(): boolean {
    for (const s of this.scopes.values()) {
      for (const p of s.proxies.values()) if (p.state !== 'sleeping') return true;
    }
    return false;
  }

  lazyStates(projectPath: string, scope: string): Record<string, LazyState> {
    const result: Record<string, LazyState> = {};
    for (const s of this.scopes.values()) {
      if (s.projectPath !== projectPath || s.scope !== scope) continue;
      for (const [name, proxy] of s.proxies) result[name] = proxy.state;
    }
    return result;
  }

  async restart(projectPath: string, scope: string, name: string): Promise<boolean> {
    let found = false;
    for (const s of this.scopes.values()) {
      if (s.projectPath !== projectPath || s.scope !== scope) continue;
      const proxy = s.proxies.get(name);
      if (!proxy) continue;
      found = true;
      await proxy.restart();
    }
    return found;
  }
}
