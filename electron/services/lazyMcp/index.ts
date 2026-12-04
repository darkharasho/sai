import path from 'node:path';
import { app } from 'electron';
import { LazyMcpRegistry } from './registry';

export { isLazyEligible, lazyBlockedByPolicy } from './eligibility';
export { LazyMcpRegistry, type LazifyContext, type LazyStateCallback } from './registry';
export type { LazyState } from './proxy';

let registry: LazyMcpRegistry | null = null;

/**
 * Process-wide registry. Importing this module loads electron (`app`, and devlog via
 * the registry); `app.getPath('userData')` is only called on the first call.
 */
export function getLazyMcpRegistry(): LazyMcpRegistry {
  registry ??= new LazyMcpRegistry({ cacheDir: path.join(app.getPath('userData'), 'mcp-cache') });
  return registry;
}
