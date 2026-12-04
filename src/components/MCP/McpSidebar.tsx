import { useState, useEffect, useMemo } from 'react';
import { ChevronRight, Plus, Search, Server } from 'lucide-react';
import McpServerList from './McpServerList';
import McpStyles from './McpStyles';
import { useMcpLive, EMPTY_CAPS } from './useMcpLive';
import { buildMcpRows, groupMcpRows, needsAttention, type McpRow } from './mcpView';
import McpDetail from './McpDetail';
import { isHttpUrl } from './McpAuthCard';
import McpServerForm from './McpServerForm';
import McpRegistryDetail from './McpRegistryDetail';
import McpIcon from './McpIcon';
import CodexMcpConfigPanel from './CodexMcpConfigPanel';
import SaiLogo from '../SaiLogo';
import type { AIProvider, McpServer, McpServerConfig, RegistryMcpServer } from '../../types';
import { SharedStyle } from '../SharedStyle';

type Tab = 'installed' | 'browse';
type View = 'list' | 'detail' | 'add' | 'edit' | 'registry-detail';

type CodexMcpRuntimeStatus = {
  available: boolean;
  reason?: string;
  servers: Array<{
    name: string;
    lifecycle: string;
    authentication: string;
    toolCount: number;
    failureReason?: string;
  }>;
};

interface McpSidebarProps {
  /** Claude's MCP configuration UI is intentionally separate from Codex's
   * isolated App Server runtime. */
  provider?: AIProvider;
  projectPath?: string;
  scope?: string;
}

export default function McpSidebar({ provider = 'claude', projectPath, scope }: McpSidebarProps) {
  const isCodex = provider === 'codex';
  // Only a Claude chat has a Claude session behind it. Every other provider
  // gets config-only mode: config + cached status, no session spawned (not
  // even by a config edit), live actions off.
  const isClaude = provider === 'claude';
  const [tab, setTab] = useState<Tab>('installed');
  const [search, setSearch] = useState('');
  const [installed, setInstalled] = useState<McpServer[]>([]);
  const [registry, setRegistry] = useState<RegistryMcpServer[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('list');
  const [selectedRegistryServer, setSelectedRegistryServer] = useState<RegistryMcpServer | null>(null);
  const [codexRuntime, setCodexRuntime] = useState<CodexMcpRuntimeStatus | null>(null);
  const [codexLoading, setCodexLoading] = useState(false);

  const loadInstalled = async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const result = await window.sai.mcpList(projectPath);
      if (Array.isArray(result)) {
        setInstalled(result);
      } else if (result?.error) {
        setError(result.error);
      } else {
        setInstalled([]);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load servers');
    }
    setLoading(false);
  };

  const loadRegistry = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await window.sai.mcpRegistryList();
      if (Array.isArray(result)) {
        setRegistry(result);
      } else if (result?.error) {
        setError(result.error);
      } else {
        setRegistry([]);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load registry');
    }
    setLoading(false);
  };

  useEffect(() => {
    if (!isCodex) loadInstalled();
  }, [isCodex, projectPath]);

  // Codex App Server owns an isolated runtime and configuration. Do not call
  // the Claude MCP APIs here: their installed list is neither shared nor safe
  // to present as Codex state.
  useEffect(() => {
    if (!isCodex) {
      setCodexRuntime(null);
      setCodexLoading(false);
      return;
    }

    let cancelled = false;
    setView('list');
    setCodexRuntime(null);
    if (!projectPath || !window.sai.codexMcpRuntimeStatus) {
      setCodexRuntime({ available: false, reason: 'Codex MCP runtime status is unavailable.', servers: [] });
      return;
    }
    setCodexLoading(true);
    window.sai.codexMcpRuntimeStatus(projectPath, scope)
      .then((status) => {
        if (!cancelled) setCodexRuntime(status);
      })
      .catch(() => {
        if (!cancelled) setCodexRuntime({ available: false, reason: 'Codex MCP runtime status is unavailable.', servers: [] });
      })
      .finally(() => {
        if (!cancelled) setCodexLoading(false);
      });
    return () => { cancelled = true; };
  }, [isCodex, projectPath, scope]);

  useEffect(() => {
    if (!isCodex && tab === 'browse' && registry.length === 0) {
      loadRegistry();
    }
  }, [isCodex, tab]);

  const live = useMcpLive(projectPath, scope, { spawn: isClaude, enabled: !isCodex });
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  // Reconnecting a healthy server leaves its status unchanged, so the click
  // needs its own feedback: a label while it runs, a short note when it lands.
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  // A stale banner must not follow the user into another view or tab.
  useEffect(() => { setActionError(null); setNotice(null); }, [view, tab]);

  // Failures (an {error} result or a rejection) go to actionError and leave the
  // form open so the user's input isn't lost. Never include config values here:
  // headers and env may hold secrets.
  const handleSave = async (config: McpServerConfig) => {
    setActionError(null);
    try {
      const res = await window.sai.mcpAdd(config, projectPath, scope, isClaude);
      if (res?.error) { setActionError(res.error); return; }
    } catch (e: any) {
      setActionError(e?.message || 'Failed to save server');
      return;
    }
    await loadInstalled(true);
    // Edit returns to the server's detail view when it still resolves, else the list.
    setView(view === 'edit' && selectedKey === `${config.source ?? 'user'}:${config.name}` ? 'detail' : 'list');
  };
  const handleAdd = (config: McpServerConfig) => handleSave(config);
  /** Registry installs skip the form, so they get its duplicate-name check here. */
  const handleInstall = (config: McpServerConfig): boolean => {
    const target = config.source ?? 'user';
    if (installed.some((s) => s.name === config.name && (s.source ?? 'user') === target)) {
      setActionError(`A server named "${config.name}" already exists in ${target === 'project' ? 'this project' : 'the global config'}.`);
      return false;
    }
    void handleAdd(config);
    return true;
  };

  const withBusy = async (row: McpRow, fn: () => Promise<{ ok: boolean; error?: string } | void>) => {
    setBusy((b) => ({ ...b, [row.key]: true }));
    setActionError(null);
    try {
      const res = await fn();
      if (res && !res.ok) setActionError(res.error ?? 'Action failed');
    } catch (e: any) {
      setActionError(e?.message || 'Action failed');
    } finally {
      setBusy((b) => ({ ...b, [row.key]: false }));
    }
  };

  const handleSignIn = (row: McpRow) => withBusy(row, async () => {
    const res = await live.authenticate(row.controlName);
    if (res.ok && res.state === 'awaiting-browser' && !isHttpUrl(res.authUrl)) {
      live.cancelAuth(row.controlName).catch(() => {});
      return { ok: false, error: "The server's sign-in link isn't a web address, so it was not opened." };
    }
    return res.ok ? { ok: true } : res;
  });
  const handleRetry = (row: McpRow) => {
    setNotice(null);
    setReconnecting(row.key);
    return withBusy(row, async () => {
      try {
        const res = await live.reconnect(row.controlName);
        if (res.ok) setNotice(`Reconnected ${row.displayName}`);
        return res;
      } finally {
        setReconnecting(null);
      }
    });
  };
  const handleToggle = (row: McpRow) => withBusy(row, async () => {
    try {
      return await live.toggle(row.name, !row.enabled, row.source, row.controlName);
    } finally {
      await loadInstalled(true);
    }
  });
  const handleRemove = async (row: McpRow) => {
    if (!row.removable) return;
    setActionError(null);
    try {
      const res = await window.sai.mcpRemove(row.name, row.source as 'user' | 'project', projectPath, scope, isClaude);
      if (res?.error) { setActionError(res.error); return; }
      setView('list');
      setSelectedKey(null);
      loadInstalled(true);
    } catch (e: any) {
      setActionError(e?.message || 'Failed to remove server');
    }
  };

  const query = search.toLowerCase();

  const rows = useMemo(
    () => buildMcpRows(installed, live.snapshot?.servers ?? {}, live.snapshot?.auth ?? {}),
    [installed, live.snapshot],
  );
  const filteredRows = useMemo(
    () => rows.filter((r) => r.name.toLowerCase().includes(query) || r.subtitle.toLowerCase().includes(query)),
    [rows, query],
  );
  const groups = useMemo(() => groupMcpRows(filteredRows), [filteredRows]);
  const attentionCount = rows.filter(needsAttention).length;
  const selectedRow = rows.find((r) => r.key === selectedKey) ?? null;

  const filteredRegistry = useMemo(
    () => registry.filter(s =>
      (s.title || '').toLowerCase().includes(query) ||
      (s.name || '').toLowerCase().includes(query) ||
      (s.description || '').toLowerCase().includes(query)
    ),
    [registry, query]
  );

  if (isCodex) {
    return (
      <div className="mcp-sidebar sidebar-mount codex-mcp-sidebar" data-testid="codex-mcp-runtime">
        <div className="codex-mcp-header">
          <Server size={15} />
          <div>
            <div className="codex-mcp-title">Codex App Server MCP</div>
            <div className="codex-mcp-subtitle">Runtime status · global configuration</div>
          </div>
        </div>
        <div className="sidebar-list">
          {codexLoading && <div className="sidebar-empty">Loading Codex MCP runtime…</div>}
          {!codexLoading && codexRuntime?.available === false && (
            <div className="codex-mcp-unavailable">{codexRuntime.reason || 'Codex MCP runtime status is unavailable.'}</div>
          )}
          {!codexLoading && codexRuntime?.available && codexRuntime.servers.length === 0 && (
            <div className="sidebar-empty">No MCP servers reported by Codex.</div>
          )}
          {!codexLoading && codexRuntime?.available && codexRuntime.servers.map((server) => (
            <div className="codex-mcp-card" key={server.name}>
              <div className="card-icon"><Server size={14} /></div>
              <div className="card-info">
                <div className="card-name">{server.name}</div>
                <div className="card-desc">{server.toolCount} {server.toolCount === 1 ? 'tool' : 'tools'} · {server.authentication}</div>
                {server.failureReason && <div className="codex-mcp-failure">{server.failureReason}</div>}
              </div>
              <span className={`codex-mcp-lifecycle codex-mcp-${server.lifecycle}`}>{server.lifecycle}</span>
            </div>
          ))}
          {!codexLoading && codexRuntime?.available && (
            <CodexMcpConfigPanel
              available
            />
          )}
        </div>
        <SharedStyle css={`
          .codex-mcp-header { display: flex; align-items: center; gap: 9px; padding: 13px 12px; border-bottom: 1px solid var(--border-hairline); color: var(--text); }
          .codex-mcp-title { font-size: 12px; font-weight: 650; }
          .codex-mcp-subtitle { margin-top: 2px; color: var(--text-muted); font-size: 10px; }
          .codex-mcp-card { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--border-hairline); }
          .codex-mcp-card .card-info { min-width: 0; flex: 1; }
          .codex-mcp-lifecycle { margin-top: 2px; color: var(--text-muted); font-size: 10px; text-transform: capitalize; white-space: nowrap; }
          .codex-mcp-running, .codex-mcp-available { color: var(--success, #6fbf73); }
          .codex-mcp-failed { color: var(--error, #e07171); }
          .codex-mcp-failure, .codex-mcp-unavailable { color: var(--text-muted); font-size: 11px; line-height: 1.4; overflow-wrap: anywhere; }
          .codex-mcp-failure { margin-top: 4px; color: var(--error, #e07171); }
          .codex-mcp-unavailable { padding: 14px 12px; }
        `} />
      </div>
    );
  }

  const renderView = () => {
    if (view === 'registry-detail' && selectedRegistryServer) {
      return (
        <McpRegistryDetail
            server={selectedRegistryServer}
            onBack={() => { setView('list'); setSelectedRegistryServer(null); }}
            onInstall={(config) => {
              if (handleInstall(config)) setSelectedRegistryServer(null);
            }}
        />
      );
    }

    if (view === 'add' || (view === 'edit' && selectedRow?.editable && selectedRow.server)) {
      return (
        <McpServerForm
          mode={view as 'add' | 'edit'}
          initial={view === 'edit' ? selectedRow!.server : undefined}
          hasProject={!!projectPath}
          existing={installed}
          onBack={() => setView(view === 'edit' ? 'detail' : 'list')}
          onSubmit={handleSave}
        />
      );
    }

    if (view === 'detail' && selectedRow) {
      return (
        <McpDetail
            row={selectedRow}
            capabilities={live.snapshot?.capabilities ?? EMPTY_CAPS}
            available={!!live.snapshot?.available}
            busy={!!busy[selectedRow.key]}
            error={actionError}
            notice={notice}
            reconnecting={reconnecting === selectedRow.key}
            onBack={() => { setView('list'); setSelectedKey(null); }}
            onReconnect={handleRetry}
            onToggle={handleToggle}
            onSignIn={handleSignIn}
            onCancelAuth={(r) => { live.cancelAuth(r.controlName).catch(() => {}); }}
            onSubmitCallbackUrl={(r, url) => withBusy(r, () => live.submitCallbackUrl(r.controlName, url))}
            onSignOut={(r) => withBusy(r, () => live.signOut(r.controlName))}
            onEdit={() => setView('edit')}
            onRemove={handleRemove}
        />
      );
    }

    return (
      <div className="mcp-sidebar sidebar-mount">
        <div className="sidebar-tabs">
          <button
            className={`sidebar-tab ${tab === 'installed' ? 'active' : ''}`}
            onClick={() => setTab('installed')}
          >
            Installed{attentionCount > 0 && <span className="tab-badge">{attentionCount}</span>}
          </button>
          <button
            className={`sidebar-tab ${tab === 'browse' ? 'active' : ''}`}
            onClick={() => setTab('browse')}
          >
            Browse
          </button>
        </div>

        <div className="sidebar-search-row">
          <div className="sidebar-search-wrap">
            <Search size={12} className="sidebar-search-icon" />
            <input
              className="sidebar-search"
              placeholder="Search servers..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <button className="add-btn" onClick={() => setView('add')}><Plus size={12} /> Add</button>
        </div>

        <div className="sidebar-list">
          {loading && (
            <div className="sidebar-empty" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
              <SaiLogo mode="scanner" size={28} />
              <span>Loading...</span>
            </div>
          )}
          {error && (
            <div className="sidebar-error">
              <div>{error}</div>
              <button className="retry-btn" onClick={() => (tab === 'installed' ? loadInstalled() : loadRegistry())}>Retry</button>
            </div>
          )}

          {!loading && !error && tab === 'installed' && live.snapshot && !live.snapshot.available && (
            <div className="mcp-unavailable">Live status unavailable — showing configuration only.</div>
          )}
          {!loading && !error && actionError && (
            <div className="mcp-error" role="alert">{actionError}</div>
          )}
          {!loading && !error && tab === 'installed' && (
            <McpServerList
              groups={groups}
              canSignIn={!!live.snapshot?.capabilities.authenticate}
              liveAvailable={!!live.snapshot?.available}
              busy={busy}
              onOpen={(r) => { setSelectedKey(r.key); setView('detail'); }}
              onSignIn={handleSignIn}
              onRetry={handleRetry}
            />
          )}

          {!loading && !error && tab === 'installed' && filteredRows.length === 0 && (
            <div className="sidebar-empty sidebar-empty-stack">
              {search
                ? <SaiLogo mode="static" size={40} className="sai-fallen" ariaLabel="" />
                : <SaiLogo mode="idle" size={40} ariaLabel="" />}
              <span>{search ? 'No matching servers' : 'No MCP servers configured'}</span>
            </div>
          )}

          {!loading && !error && tab === 'browse' && filteredRegistry.map(server => (
            <div
              key={server.name}
              className="sidebar-card"
              onClick={() => { setSelectedRegistryServer(server); setView('registry-detail'); }}
            >
              <McpIcon iconUrl={server.iconUrl} />
              <div className="card-info">
                <div className="card-name">{server.title || server.name}</div>
                <div className="card-desc">{server.description}</div>
              </div>
              <div className="card-right">
                {server.installed ? (
                  <span className="card-installed">Installed</span>
                ) : (
                  <button className="card-install-btn" onClick={(e) => {
                    e.stopPropagation();
                    handleInstall({ name: server.name, transport: server.transport });
                  }}>Install</button>
                )}
                <ChevronRight size={12} className="card-chevron" />
              </div>
            </div>
          ))}

          {!loading && !error && tab === 'browse' && filteredRegistry.length === 0 && (
            <div className="sidebar-empty sidebar-empty-stack">
              {search
                ? <SaiLogo mode="static" size={40} className="sai-fallen" ariaLabel="" />
                : <SaiLogo mode="idle" size={40} ariaLabel="" />}
              <span>{search ? 'No matching servers' : 'No servers found'}</span>
            </div>
          )}
        </div>

        <SharedStyle css={`
          .mcp-sidebar {
            width: var(--sidebar-width);
            background: var(--surface-1);
            border-right: 1px solid var(--border-subtle);
            display: flex;
            flex-direction: column;
            overflow: hidden;
            flex-shrink: 0;
          }
          .sidebar-tabs {
            display: flex;
            border-bottom: 1px solid var(--border-hairline);
          }
          .sidebar-tab {
            flex: 1;
            padding: 9px 12px;
            text-align: center;
            font-size: 11px;
            background: none;
            border: none;
            color: var(--text-muted);
            cursor: pointer;
            position: relative;
            transition: color var(--dur-fast) var(--ease-out-soft);
          }
          .sidebar-tab::after {
            content: '';
            position: absolute;
            left: 8px;
            right: 8px;
            bottom: 0;
            height: 2px;
            background: var(--accent);
            transform: scaleX(0);
            transform-origin: center;
            transition: transform var(--dur-base) var(--ease-out-soft);
          }
          .sidebar-tab.active {
            color: var(--accent);
            font-weight: 600;
          }
          .sidebar-tab.active::after { transform: scaleX(1); }
          .sidebar-tab:hover { color: var(--text); }
          .sidebar-search-row {
            display: flex;
            gap: 6px;
            padding: 8px;
          }
          .sidebar-search-wrap {
            position: relative;
            flex: 1;
          }
          .sidebar-search-icon {
            position: absolute;
            left: 10px;
            top: 50%;
            transform: translateY(-50%);
            color: var(--text-muted);
          }
          .sidebar-search {
            width: 100%;
            padding: 6px 10px 6px 28px;
            background: var(--surface-2);
            border: 1px solid var(--border-hairline);
            border-radius: 6px;
            color: var(--text);
            font-size: 11px;
            outline: none;
            font-family: inherit;
          }
          .sidebar-search:focus { border-color: var(--accent); }
          .add-btn {
            padding: 6px 10px;
            background: var(--surface-4);
            border: none;
            border-radius: 6px;
            color: var(--accent);
            font-size: 11px;
            cursor: pointer;
            font-weight: 600;
            white-space: nowrap;
          }
          .add-btn:hover { background: var(--border-subtle); }
          .sidebar-list {
            flex: 1;
            overflow-y: auto;
            padding: 0 8px 8px;
          }
          .sidebar-card {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 10px;
            background: var(--surface-2);
            border-radius: 6px;
            margin-bottom: 4px;
            cursor: pointer;
            transition: background 0.15s;
          }
          .sidebar-card:hover { background: var(--surface-4); }
          .card-icon {
            width: 28px;
            height: 28px;
            background: var(--surface-4);
            border-radius: 6px;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 14px;
            flex-shrink: 0;
          }
          .card-icon-img {
            width: 28px;
            height: 28px;
            border-radius: 6px;
            object-fit: cover;
            flex-shrink: 0;
          }
          .card-info { flex: 1; min-width: 0; }
          .card-name {
            font-weight: 600;
            font-size: 12px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .card-desc {
            font-size: 10px;
            color: var(--text-muted);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .card-right {
            display: flex;
            align-items: center;
            gap: 6px;
            flex-shrink: 0;
          }
          .sidebar-tab .tab-badge { display: inline-block; min-width: 16px; padding: 0 5px; margin-left: 5px; border-radius: 8px; background: var(--red); color: var(--bg-primary); font-size: 10px; line-height: 15px; }
          .mcp-unavailable { margin: 8px 10px; padding: 6px 8px; font-size: 11px; color: var(--text-secondary); background: var(--surface-2); border: 1px solid var(--border-subtle); border-radius: 6px; }
          .card-chevron { color: var(--text-muted); font-size: 10px; }
          .card-install-btn {
            padding: 2px 8px;
            background: var(--surface-4);
            border: none;
            border-radius: 4px;
            font-size: 10px;
            color: var(--accent);
            cursor: pointer;
          }
          .card-install-btn:hover { background: var(--border-subtle); }
          .card-installed { font-size: 10px; color: var(--text-muted); }
          .sidebar-empty {
            text-align: center;
            padding: 24px;
            color: var(--text-muted);
            font-size: 12px;
          }
          .sidebar-empty-stack {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 12px;
            padding: 32px 16px;
          }
          .sidebar-error {
            text-align: center;
            padding: 16px;
            color: var(--red);
            font-size: 11px;
          }
          .retry-btn {
            margin-top: 8px;
            padding: 4px 12px;
            background: var(--surface-4);
            border: none;
            border-radius: 4px;
            color: var(--accent);
            cursor: pointer;
            font-size: 11px;
          }
        `} />
      </div>
    );
  };

  return (
    <>
      <McpStyles />
      {view === 'list' ? renderView() : (
        <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}>
          {/* The detail view renders its own error; the container stays mounted so view state survives. */}
          {actionError && view !== 'detail' && <div className="mcp-error" role="alert">{actionError}</div>}
          {renderView()}
        </div>
      )}
    </>
  );
}
