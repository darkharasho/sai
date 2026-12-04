// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  collectClaudeJsonServers,
  collectPluginSdkConfigs,
  type ClaudeJsonConfig,
} from '@electron/services/claudeBackend/externalMcp';

const HOME = '/home/user';

describe('collectClaudeJsonServers', () => {
  it('returns user servers, dropping disabled-list and entry-level disabled', () => {
    const config: ClaudeJsonConfig = {
      mcpServers: {
        github: { command: 'npx', args: ['-y', 'server-github'] },
        linear: { type: 'http', url: 'https://mcp.linear.app/mcp' },
        off: { command: 'x', disabled: true },
        listed: { command: 'y' },
      },
      projects: { [HOME]: { disabledMcpServers: ['listed'] } },
    };
    const out = collectClaudeJsonServers(config, HOME);
    expect(Object.keys(out).sort()).toEqual(['github', 'linear']);
  });

  it('normalizes streamable-http to http and infers type from url', () => {
    const config: ClaudeJsonConfig = {
      mcpServers: {
        a: { type: 'streamable-http', url: 'https://x.example/mcp' },
        b: { url: 'https://x.example/sse' },
        c: { url: 'https://x.example/mcp' },
      },
    };
    const out = collectClaudeJsonServers(config, HOME) as Record<string, { type?: string }>;
    expect(out.a.type).toBe('http');
    expect(out.b.type).toBe('sse');
    expect(out.c.type).toBe('http');
  });

  it('strips the disabled flag and non-stdio keys from command servers', () => {
    const config: ClaudeJsonConfig = {
      mcpServers: { s: { command: 'x', args: ['a'], env: { K: 'v' } } },
    };
    const out = collectClaudeJsonServers(config, HOME);
    expect(out.s).toEqual({ command: 'x', args: ['a'], env: { K: 'v' } });
  });

  it('empty/missing config → empty object', () => {
    expect(collectClaudeJsonServers({}, HOME)).toEqual({});
  });
});

describe('collectPluginSdkConfigs', () => {
  const installed = {
    plugins: {
      'tools@official': [{ installPath: '/plugins/tools' }],
      'extra@official': [{ installPath: '/plugins/extra' }],
    },
  };
  const pluginMcp: Record<string, Record<string, any>> = {
    '/plugins/tools': { alpha: { command: 'a' }, beta: { command: 'b' } },
    '/plugins/extra': {},
  };
  const read = (p: string) => pluginMcp[p] ?? {};

  it('maps enabled plugins to local SDK plugin configs', () => {
    const { plugins, servers } = collectPluginSdkConfigs(installed, {}, {}, HOME, read);
    expect(plugins).toEqual([
      { type: 'local', path: '/plugins/tools' },
      { type: 'local', path: '/plugins/extra' },
    ]);
    expect(servers).toEqual({});
  });

  it('skips plugins disabled in settings.enabledPlugins', () => {
    const { plugins } = collectPluginSdkConfigs(
      installed,
      { enabledPlugins: { 'tools@official': false } },
      {},
      HOME,
      read,
    );
    expect(plugins).toEqual([{ type: 'local', path: '/plugins/extra' }]);
  });

  it('partially-disabled plugin → skipMcpDiscovery + SAI owns enabled subset', () => {
    const config: ClaudeJsonConfig = {
      projects: { [HOME]: { disabledMcpServers: ['plugin:tools:alpha'] } },
    };
    const { plugins, servers } = collectPluginSdkConfigs(installed, {}, config, HOME, read);
    expect(plugins[0]).toEqual({ type: 'local', path: '/plugins/tools', skipMcpDiscovery: true });
    expect(Object.keys(servers)).toEqual(['plugin:tools:beta']);
  });

  it('fully-disabled plugin servers → skipMcpDiscovery with no re-added servers', () => {
    const config: ClaudeJsonConfig = {
      projects: { [HOME]: { disabledMcpServers: ['plugin:tools:alpha', 'plugin:tools:beta'] } },
    };
    const { plugins, servers } = collectPluginSdkConfigs(installed, {}, config, HOME, read);
    expect(plugins[0]).toEqual({ type: 'local', path: '/plugins/tools', skipMcpDiscovery: true });
    expect(servers).toEqual({});
  });

  it('dedupes repeated install paths', () => {
    const dup = { plugins: { 'tools@official': [{ installPath: '/plugins/tools' }, { installPath: '/plugins/tools' }] } };
    const { plugins } = collectPluginSdkConfigs(dup, {}, {}, HOME, read);
    expect(plugins).toHaveLength(1);
  });

  describe('lazy takeover', () => {
    const inst = { plugins: { 'p@m': [{ installPath: '/plugins/p' }] } };
    const mk = (servers: Record<string, any>) => (path: string) => (path === '/plugins/p' ? servers : {});
    const lazy = { alwaysRunning: new Set<string>() };

    it('takes over a plugin with a stdio server', () => {
      const { plugins, servers } = collectPluginSdkConfigs(inst, {}, {}, HOME, mk({ chrome: { command: 'npx', args: ['x'] } }), lazy);
      expect((plugins[0] as any).skipMcpDiscovery).toBe(true);
      expect((servers['plugin:p:chrome'] as any).command).toBe('npx');
    });

    it('keeps remote servers of a taken-over plugin', () => {
      const { servers } = collectPluginSdkConfigs(inst, {}, {}, HOME,
        mk({ chrome: { command: 'npx' }, api: { type: 'http', url: 'u' } }), lazy);
      expect(servers['plugin:p:chrome']).toBeDefined();
      expect(servers['plugin:p:api']).toEqual({ type: 'http', url: 'u' });
    });

    it('no takeover when all stdio servers are always-running', () => {
      const { plugins, servers } = collectPluginSdkConfigs(inst, {}, {}, HOME,
        mk({ chrome: { command: 'npx' } }), { alwaysRunning: new Set(['plugin:p:chrome']) });
      expect(plugins).toEqual([{ type: 'local', path: '/plugins/p' }]);
      expect(servers).toEqual({});
    });

    it('no takeover without the lazy option', () => {
      const { plugins, servers } = collectPluginSdkConfigs(inst, {}, {}, HOME, mk({ chrome: { command: 'npx' } }));
      expect(plugins).toEqual([{ type: 'local', path: '/plugins/p' }]);
      expect(servers).toEqual({});
    });

    it('expands CLAUDE_PLUGIN_ROOT', () => {
      const { servers } = collectPluginSdkConfigs(inst, {}, {}, HOME,
        mk({ s: { command: '${CLAUDE_PLUGIN_ROOT}/bin', args: ['${CLAUDE_PLUGIN_ROOT}/srv.js'], env: { D: '${CLAUDE_PLUGIN_ROOT}/d' } } }), lazy);
      const e = servers['plugin:p:s'] as any;
      expect(e.command).toBe('/plugins/p/bin');
      expect(e.args[0]).toBe('/plugins/p/srv.js');
      expect(e.env).toEqual({ D: '/plugins/p/d', CLAUDE_PLUGIN_ROOT: '/plugins/p' });
    });

    it('takes over a plugin whose only placeholder is CLAUDE_PLUGIN_ROOT', () => {
      const { plugins } = collectPluginSdkConfigs(inst, {}, {}, HOME,
        mk({ s: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/srv.js'] } }), lazy);
      expect((plugins[0] as any).skipMcpDiscovery).toBe(true);
    });

    it('no takeover when the stdio server uses ${CLAUDE_PLUGIN_DATA}', () => {
      const { plugins, servers } = collectPluginSdkConfigs(inst, {}, {}, HOME,
        mk({ s: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/srv.js'], env: { DATA: '${CLAUDE_PLUGIN_DATA}' } } }), lazy);
      expect(plugins).toEqual([{ type: 'local', path: '/plugins/p' }]);
      expect(servers).toEqual({});
    });

    it('no takeover when the stdio server uses ${user_config.*} or ${VAR}', () => {
      for (const s of [
        { command: 'node', args: ['--key=${user_config.api_key}'] },
        { command: 'node', env: { K: '${API_KEY}' } },
      ]) {
        const { plugins } = collectPluginSdkConfigs(inst, {}, {}, HOME, mk({ s }), lazy);
        expect(plugins).toEqual([{ type: 'local', path: '/plugins/p' }]);
      }
    });

    it('no takeover when a sibling server needs plugin-only expansion, even if another is eligible', () => {
      const { plugins, servers } = collectPluginSdkConfigs(inst, {}, {}, HOME,
        mk({ ok: { command: 'npx' }, data: { command: 'node', env: { D: '${CLAUDE_PLUGIN_DATA}/x' } } }), lazy);
      expect(plugins).toEqual([{ type: 'local', path: '/plugins/p' }]);
      expect(servers).toEqual({});
    });

    it('expands CLAUDE_PLUGIN_ROOT on the partial-disable path too', () => {
      const config: ClaudeJsonConfig = { projects: { [HOME]: { disabledMcpServers: ['plugin:p:x'] } } };
      const { servers } = collectPluginSdkConfigs(inst, {}, config, HOME,
        mk({ x: { command: 'x' }, s: { command: 'n', args: ['${CLAUDE_PLUGIN_ROOT}/a'] } }));
      expect((servers['plugin:p:s'] as any).args[0]).toBe('/plugins/p/a');
    });
  });
});
