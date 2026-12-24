// 极简 MCP stdio 客户端：支持 initialize / tools/list / tools/call（JSON-RPC 换行分隔）
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// MCP 外部进程的工作目录固定为项目根目录（pixel-team-office/），便于配置相对路径如 src/mcp-servers/pcb-mes/pcb-mes-mcp.mjs
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const sessions = new Map(); // key -> { proc, tools, pending }

function send(proc, msg) {
  proc.stdin.write(JSON.stringify(msg) + '\n');
}

export const sigOf = cfg => `${cfg.command}|${(cfg.args || []).join(' ')}`;
export function connect(key, cfg) {
  key = sigOf(cfg); // 以命令签名作为会话 key：同名服务器配置变化时会新建会话
  if (sessions.has(key)) return sessions.get(key);
  if (!cfg.command) throw new Error('MCP 服务器未配置 command');
  const proc = spawn(cfg.command, cfg.args || [], {
    cwd: cfg.cwd || PROJECT_ROOT,
    env: { ...process.env, ...(cfg.env || {}) },
    shell: true,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const session = { proc, tools: [], pending: new Map(), nextId: 1, buf: '' };
  const settle = (id, ok, payload) => {
    const p = session.pending.get(id);
    if (p) { session.pending.delete(id); ok ? p.resolve(payload) : p.reject(payload); }
  };
  proc.stdout.on('data', d => {
    session.buf += d.toString('utf8');
    let i;
    while ((i = session.buf.indexOf('\n')) >= 0) {
      const line = session.buf.slice(0, i).trim();
      session.buf = session.buf.slice(i + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && session.pending.has(msg.id)) settle(msg.id, !msg.error, msg.error || msg.result);
      } catch { /* 忽略非 JSON 输出 */ }
    }
  });
  proc.on('exit', code => {
    for (const [, p] of session.pending) p.reject(new Error(`MCP 进程退出 (code=${code})`));
    sessions.delete(key);
  });
  proc.on('error', e => { sessions.delete(key); });
  proc.stderr.on('data', () => {});
  sessions.set(key, session);
  return session;
}

function request(session, method, params, timeoutMs = 30000) {
  const id = session.nextId++;
  return new Promise((resolve, reject) => {
    session.pending.set(id, { resolve, reject });
    send(session.proc, { jsonrpc: '2.0', id, method, params });
    setTimeout(() => {
      if (session.pending.has(id)) { session.pending.delete(id); reject(new Error(`MCP 调用超时：${method}`)); }
    }, timeoutMs);
  });
}

export async function initSession(key, cfg) {
  const s = connect(key, cfg);
  if (s.ready) return s;
  if (!s.initPromise) {
    s.initPromise = (async () => {
      await request(s, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'pixel-team-office', version: '0.1.0' },
      });
      send(s.proc, { jsonrpc: '2.0', method: 'notifications/initialized' });
      const list = await request(s, 'tools/list', {});
      s.tools = list.tools || [];
      s.ready = true;
      return s;
    })().catch(e => { s.initPromise = null; throw e; });
  }
  return s.initPromise;
}

export async function listTools(key, cfg) {
  const s = await initSession(key, cfg);
  return s.tools;
}

export async function callTool(key, cfg, name, args) {
  const s = await initSession(key, cfg);
  const r = await request(s, 'tools/call', { name, arguments: args || {} }, 60000);
  const text = (r?.content || []).map(c => c.text ?? JSON.stringify(c)).join('\n');
  return r?.isError ? '[错误] ' + text : text;
}

export function toOpenAITools(serverKey, tools) {
  return tools.map(t => ({
    type: 'function',
    function: { name: `mcp__${serverKey}__${t.name}`, description: `[MCP:${serverKey}] ${t.description || ''}`, parameters: t.inputSchema || { type: 'object', properties: {} } },
  }));
}

export function toAnthropicTools(serverKey, tools) {
  return tools.map(t => ({
    name: `mcp__${serverKey}__${t.name}`, description: `[MCP:${serverKey}] ${t.description || ''}`, input_schema: t.inputSchema || { type: 'object', properties: {} },
  }));
}

/** 如果该服务器已有已初始化的会话且拿到了工具列表，返回缓存的工具名 */
export function cachedTools(cfg) {
  const sig = `${cfg.command}|${(cfg.args || []).join(' ')}`;
  const s = sessions.get(sig) || null;
  return s?.ready ? s.tools.map(t => t.name) : null;
}

export async function closeAll() {
  for (const s of sessions.values()) { try { s.proc.kill(); } catch {} }
  sessions.clear();
}
