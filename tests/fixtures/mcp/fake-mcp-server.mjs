#!/usr/bin/env node
// Fake stdio MCP server for tests. Newline-delimited JSON-RPC, no dependencies.
// Env: FAKE_TOOLS, FAKE_INSTRUCTIONS, FAKE_START_DELAY_MS, FAKE_GRANDCHILD_PIDFILE,
//      FAKE_GRANDCHILD_IGNORE_TERM=1 (the grandchild ignores SIGTERM),
//      FAKE_SPAWN_LOG, FAKE_ASK_ROOTS, FAKE_RESOURCES (advertise resources, implement
//      resources/list but NOT resources/templates/list), FAKE_PAGE_SIZE (paginate tools/list), FAKE_TOOLS_LIST_ERROR (tools/list fails with -32603)
// Tools: echo, crash, slow {ms}, roots (with FAKE_ASK_ROOTS), env {key} (returns process.env[key] or '')
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const env = process.env;
const tools = (env.FAKE_TOOLS || 'echo').split(',').map((s) => s.trim()).filter(Boolean);
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

if (env.FAKE_SPAWN_LOG) fs.appendFileSync(env.FAKE_SPAWN_LOG, `start ${process.pid}\n`);
if (env.FAKE_GRANDCHILD_PIDFILE && env.FAKE_GRANDCHILD_IGNORE_TERM === '1') {
  // Grandchild that ignores SIGTERM; it writes its own pid once the handler is
  // installed, so the pidfile appearing means TERM can no longer stop it.
  const script = `process.on('SIGTERM', () => {}); require('fs').writeFileSync(${JSON.stringify(env.FAKE_GRANDCHILD_PIDFILE)}, String(process.pid)); setInterval(() => {}, 1e6);`;
  const gc = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
  gc.unref();
} else if (env.FAKE_GRANDCHILD_PIDFILE) {
  const gc = spawn('sleep', ['600'], { stdio: 'ignore' });
  gc.unref();
  fs.writeFileSync(env.FAKE_GRANDCHILD_PIDFILE, String(gc.pid));
}

let serverSeq = 0;
const serverPending = new Map();

async function callTool(id, name, args) {
  if (!tools.includes(name)) return fail(id, -32602, `Unknown tool: ${name}`);
  if (name === 'crash') process.exit(1);
  if (name === 'slow') {
    await new Promise((r) => setTimeout(r, Number(args?.ms) || 0));
    return reply(id, { content: [{ type: 'text', text: 'slow done' }] });
  }
  if (name === 'env') return reply(id, { content: [{ type: 'text', text: String(env[args?.key] ?? '') }] });
  if (name === 'roots' && env.FAKE_ASK_ROOTS === '1') {
    const rid = `srv-${++serverSeq}`;
    serverPending.set(rid, (res) => reply(id, { content: [{ type: 'text', text: JSON.stringify(res.result ?? res.error) }] }));
    return send({ jsonrpc: '2.0', id: rid, method: 'roots/list' });
  }
  return reply(id, { content: [{ type: 'text', text: JSON.stringify(args ?? {}) }] });
}

async function handle(msg) {
  if (msg.method === undefined) { // response to a server->client request
    const h = serverPending.get(msg.id);
    if (h) { serverPending.delete(msg.id); h(msg); }
    return;
  }
  const { id, method, params } = msg;
  switch (method) {
    case 'initialize': {
      const delay = Number(env.FAKE_START_DELAY_MS) || 0;
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const result = {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: true }, ...(env.FAKE_RESOURCES ? { resources: {} } : {}) },
        serverInfo: { name: 'fake-mcp', version: '1.0.0' },
      };
      if (env.FAKE_INSTRUCTIONS) result.instructions = env.FAKE_INSTRUCTIONS;
      return reply(id, result);
    }
    case 'notifications/initialized': return;
    case 'ping': return reply(id, {});
    case 'tools/list': {
      if (env.FAKE_TOOLS_LIST_ERROR) return fail(id, -32603, 'internal error');
      const all = tools.map((name) => ({
        name, description: `fake ${name}`,
        inputSchema: { type: 'object', properties: {}, additionalProperties: true },
      }));
      const size = Number(env.FAKE_PAGE_SIZE) || 0;
      if (!size) return reply(id, { tools: all });
      const start = Number(params?.cursor) || 0;
      const result = { tools: all.slice(start, start + size) };
      if (start + size < all.length) result.nextCursor = String(start + size);
      return reply(id, result);
    }
    case 'resources/list':
      if (!env.FAKE_RESOURCES) return fail(id, -32601, `Method not found: ${method}`);
      return reply(id, { resources: [] });
    case 'tools/call': return callTool(id, params?.name, params?.arguments);
    default:
      if (id !== undefined) fail(id, -32601, `Method not found: ${method}`);
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)); } catch { /* ignore bad line */ }
  }
});
process.stdin.on('end', () => process.exit(0));
