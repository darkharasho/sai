import path from 'node:path';
import { app } from 'electron';
import { LazyMcpRegistry } from './registry';

export { isLazyEligible, lazyBlockedByPolicy } from './eligibility';
export { LazyMcpRegistry, type LazifyContext, type LazyStateCallback } from './registry';
export type { LazyState } from './proxy';

let registry: LazyMcpRegistry | null = null;

/** Process-wide registry; the cache dir is resolved on first call so importing this never touches electron. */
export function getLazyMcpRegistry(): LazyMcpRegistry {
  registry ??= new LazyMcpRegistry({ cacheDir: path.join(app.getPath('userData'), 'mcp-cache') });
  return registry;
}
