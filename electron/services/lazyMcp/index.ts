import path from 'node:path';
import { app } from 'electron';
import { LazyMcpRegistry } from './registry';

export { isLazyEligible, lazyBlockedByPolicy } from './eligibility';
export { LazyMcpRegistry, type LazifyContext, type LazyStateCallback } from './registry';
export type { LazyState } from './proxy';

let registry: LazyMcpRegistry | null = null;

/** Process-wide registry. This module imports electron's `app`; the cache dir is only resolved on first call. */
export function getLazyMcpRegistry(): LazyMcpRegistry {
  registry ??= new LazyMcpRegistry({ cacheDir: path.join(app.getPath('userData'), 'mcp-cache') });
  return registry;
}
