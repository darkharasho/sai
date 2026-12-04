import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StdioEntry } from './cache';

const NEVER_WRAP = new Set(['sai', 'claude-in-chrome', 'computer-use']);
const POLICY_KEYS = ['allowedMcpServers', 'deniedMcpServers', 'allowManagedMcpServersOnly'];

const hasPlaceholder = (v: unknown) => typeof v === 'string' && v.includes('${');

/**
 * True for a stdio entry (string `command`, `type` absent or 'stdio') that may be replaced by a lazy proxy.
 * Entries still holding a `${...}` placeholder in command, args or env are not: the CLI expands
 * `${VAR}` / `${VAR:-default}` (and, for plugins, `${CLAUDE_PLUGIN_DATA}` / `${user_config.*}`) in
 * stdio configs but passes `type:'sdk'` entries through untouched, so a wrapped server would get the
 * literal text. Plugin entries are checked after CLAUDE_PLUGIN_ROOT expansion.
 */
export function isLazyEligible(name: string, entry: unknown, alwaysRunning: ReadonlySet<string>): entry is StdioEntry {
  if (NEVER_WRAP.has(name) || alwaysRunning.has(name)) return false;
  if (!entry || typeof entry !== 'object') return false;
  const e = entry as Record<string, unknown>;
  if (typeof e.command !== 'string' || !e.command) return false;
  if (e.type !== undefined && e.type !== 'stdio') return false;
  if (hasPlaceholder(e.command)) return false;
  if (Array.isArray(e.args) && e.args.some(hasPlaceholder)) return false;
  if (e.env && typeof e.env === 'object' && Object.values(e.env as Record<string, unknown>).some(hasPlaceholder)) return false;
  return true;
}

function managedSettingsPath(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode\\managed-settings.json';
  return '/etc/claude-code/managed-settings.json';
}

const MAC_MDM_DIR = '/Library/Managed Preferences';
const MAC_MDM_PLIST = 'com.anthropic.claudecode.plist';

/** Injectable for tests; every field defaults to the real machine. */
export interface PolicySources {
  platform?: NodeJS.Platform;
  /** The main managed-settings.json; its `managed-settings.d/` drop-ins are read too. */
  managedPath?: string;
  listDir?: (dir: string) => string[];
  exists?: (p: string) => boolean;
  username?: string;
}

/** Any policy key at any depth (server-managed files may wrap settings in an object). */
function hasPolicyKey(data: unknown, depth = 0): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data) || depth > 3) return false;
  const obj = data as Record<string, unknown>;
  if (POLICY_KEYS.some((k) => obj[k] !== undefined)) return true;
  return Object.values(obj).some((v) => hasPolicyKey(v, depth + 1));
}

/**
 * True when managed, server-managed or user settings restrict MCP servers; lazy
 * wrapping would bypass that policy (the CLI doesn't filter sdk servers).
 *
 * Sources: managed-settings.json + every managed-settings.d/*.json beside it,
 * ~/.claude/remote-settings.json and ~/.claude/policy-limits.json (server-managed),
 * and ~/.claude/settings.json. (SAI reads ~/.claude everywhere, not
 * CLAUDE_CONFIG_DIR, so neither does this.)
 *
 * OS-level MDM, decided per platform:
 * - macOS: an MDM profile for Claude Code at /Library/Managed Preferences[/<user>]/
 *   com.anthropic.claudecode.plist turns lazy off whatever it contains — the
 *   plist may be binary, so we fail closed on its existence instead of parsing it.
 * - Windows: the registry policy (HKLM\SOFTWARE\Policies\ClaudeCode) is NOT
 *   checked; reading it would mean spawning `reg query` on every session start.
 *   An admin restricting MCP servers that way should also ship managed-settings.json
 *   (which is checked), or users can list servers under mcpAlwaysRunning.
 */
export function lazyBlockedByPolicy(readJson: (p: string) => unknown, homedir: string, sources: PolicySources = {}): boolean {
  const platform = sources.platform ?? process.platform;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const managed = sources.managedPath ?? managedSettingsPath(platform);
  const listDir = sources.listDir ?? ((d: string) => fs.readdirSync(d));
  const exists = sources.exists ?? fs.existsSync;

  if (platform === 'darwin') {
    let user = sources.username;
    if (user === undefined) { try { user = os.userInfo().username; } catch { user = ''; } }
    const plists = [p.join(MAC_MDM_DIR, MAC_MDM_PLIST), ...(user ? [p.join(MAC_MDM_DIR, user, MAC_MDM_PLIST)] : [])];
    if (plists.some((f) => { try { return exists(f); } catch { return false; } })) return true;
  }

  const dropInDir = p.join(p.dirname(managed), 'managed-settings.d');
  let dropIns: string[] = [];
  try {
    dropIns = listDir(dropInDir).filter((f) => f.endsWith('.json')).sort().map((f) => p.join(dropInDir, f));
  } catch { /* no drop-in dir */ }
  const claudeDir = p.join(homedir, '.claude');
  const files = [
    managed,
    ...dropIns,
    p.join(claudeDir, 'remote-settings.json'),
    p.join(claudeDir, 'policy-limits.json'),
    p.join(claudeDir, 'settings.json'),
  ];
  for (const f of files) {
    let data: unknown;
    try { data = readJson(f); } catch { continue; }
    if (hasPolicyKey(data)) return true;
  }
  return false;
}
