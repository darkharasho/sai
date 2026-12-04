import path from 'node:path';
import type { StdioEntry } from './cache';

const NEVER_WRAP = new Set(['sai', 'claude-in-chrome', 'computer-use']);
const POLICY_KEYS = ['allowedMcpServers', 'deniedMcpServers', 'allowManagedMcpServersOnly'];

/** True for a stdio entry (string `command`, `type` absent or 'stdio') that may be replaced by a lazy proxy. */
export function isLazyEligible(name: string, entry: unknown, alwaysRunning: ReadonlySet<string>): entry is StdioEntry {
  if (NEVER_WRAP.has(name) || alwaysRunning.has(name)) return false;
  if (!entry || typeof entry !== 'object') return false;
  const e = entry as Record<string, unknown>;
  if (typeof e.command !== 'string' || !e.command) return false;
  return e.type === undefined || e.type === 'stdio';
}

function managedSettingsPath(): string {
  if (process.platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  if (process.platform === 'win32') return 'C:\\Program Files\\ClaudeCode\\managed-settings.json';
  return '/etc/claude-code/managed-settings.json';
}

/** True when managed or user settings restrict MCP servers; lazy wrapping would bypass that policy. */
export function lazyBlockedByPolicy(readJson: (p: string) => unknown, homedir: string): boolean {
  const files = [managedSettingsPath(), path.join(homedir, '.claude', 'settings.json')];
  for (const f of files) {
    let data: unknown;
    try { data = readJson(f); } catch { continue; }
    if (!data || typeof data !== 'object') continue;
    if (POLICY_KEYS.some((k) => (data as Record<string, unknown>)[k] !== undefined)) return true;
  }
  return false;
}
