// 像素团队办公室（pixel-team-office）后端：零依赖 Node HTTP 服务（REST + SSE 流式对话 + 任务编排）
import './env.js';
import { CONFIG, MODELS } from './config.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';
import * as llm from './llm.js';
import * as mcp from './mcp.js';
import * as quota from './quota.js';
import * as feeding from './feeding.js';
import * as map from './map.js';
import { runAgent, parseMentions, extractSendMarkers, refreshMcpTools } from './runner.js';
import { shouldFinalize, humanizeFinal, HUMANIZE_SKILL } from './finalizer.js';
import { getNotes, SANDBOX } from './tools.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.TEAM_PORT || CONFIG.server?.port || 7900);
const DIST = path.resolve(__dirname, '../../web/dist');
const TEAM_TEMPLATE = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../team-template.json'), 'utf8'));

// ---------- 工具函数 ----------
// Node 14 兼容：简易 AbortController
class AbortCtl {
  constructor() { this.signal = { aborted: false, _ls: [], addEventListener: (t, fn) => { if (t === 'abort') this.signal._ls.push(fn); } }; }
  abort() { this.signal.aborted = true; for (const fn of this.signal._ls.splice(0)) { try { fn(); } catch {} } }
}
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = ''; req.on('data', c => { buf += c; if (buf.length > 5e6) reject(new Error('body too large')); });
    req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch { reject(Object.assign(new Error('JSON 格式错误'), { status: 400 })); } });
    req.on('error', reject);
  });
}

// ---------- 会话组（一个话题下的多人对话） ----------
function getGroupMemberState(group, agentId) {
  if (!group.members[agentId]) group.members[agentId] = { history: [], messages: [] };
  group.members[agentId].busy = false; // busy 只存在于运行时，不持久化
  return group.members[agentId];
}

/** 向 SSE 连接推送事件 */
const listeners = new Map(); // groupId -> Set<fn>
const chan = id => String(id).replace(/^g:/, '');
function subscribe(groupId, fn) {
  const k = chan(groupId);
  if (!listeners.has(k)) listeners.set(k, new Set());
  listeners.get(k).add(fn);
  return () => { listeners.get(k)?.delete(fn); };
}
function broadcast(groupId, ev) {
  for (const fn of listeners.get(chan(groupId)) || []) { try { fn(ev); } catch {} }
}

function saveGroup(group) {
  group.updatedAt = Date.now();
  // busy 是运行时状态，不落盘
  const members = {};
  for (const [id, st] of Object.entries(group.members)) members[id] = { history: st.history, messages: st.messages };
  store.saveSession({ ...group, members });
}

/** 构造协同消息：其他 Agent 作为「系统转达」插入对方上下文 */
function collabText(from, text) {
  return `【来自 ${from.name}（${from.role}）的消息】\n${text}\n\n（如需回复，可在回复末尾附加 [[SEND:${from.id}|回复内容]] 自动发回给对方，不用 @ 也行）`;
}

/**
 * 驱动一个 Agent 在组内发言（单流），完成后解析 [[SEND:...]] 派发协同任务
 */
async function runAgentInGroup({ group, agent, content, from = null, fromUser = true, taskQueue }) {
  const st = getGroupMemberState(group, agent.id);
  if (st.busy) { // 正在说：排队
    st.queue = st.queue || [];
    st.queue.push({ content, from, fromUser });
    broadcast(group.id, { type: 'queued', agentId: agent.id, content });
    saveGroup(group);
    return;
  }
  st.busy = true;
  const mcpCfg = store.getMcp();
  await refreshMcpTools(agent, mcpCfg); // 先拉取外部 MCP 工具列表，再推送“正在思考”状态
  const msg = { id: store.uid('m'), role: 'agent', agentId: agent.id, content, from: from ? from.name : '你', fromId: from?.id || 'user', at: Date.now(), live: true, text: '', steps: [] };
  st.messages.push(msg);
  group.messages.push(msg.id);
  broadcast(group.id, { type: 'message', message: msg });
  saveGroup(group);

  const check = () => taskQueue.cancelled.has(group.id);
  const send = ev => {
    if (ev.type === 'delta') { msg.text += ev.text; broadcast(group.id, { type: 'delta', agentId: agent.id, messageId: msg.id, text: ev.text }); }
    else if (ev.type === 'status') broadcast(group.id, { type: 'status', agentId: agent.id, state: ev.state });
    else if (ev.type === 'tool_start') { msg.steps.push({ name: ev.name, args: ev.args, output: null }); broadcast(group.id, { type: 'tool_start', agentId: agent.id, messageId: msg.id, id: ev.id, name: ev.name, args: ev.args }); }
    else if (ev.type === 'tool_end') { const s = msg.steps.find(x => x.name === ev.name && x.output === null); if (s) s.output = ev.output; broadcast(group.id, { type: 'tool_end', agentId: agent.id, messageId: msg.id, id: ev.id, name: ev.name, output: ev.output }); }
  };

  try {
    const notes = [];
    const iid = group.industry || agent.industry || '';
    const kb = (group.kb === 'industry' || group.kb === 'auto' || !group.kb) ? [readIndustryKb(iid), readKb()].filter(Boolean).join('\n\n---\n\n') : (group.kb || '');
    const promptContent = from ? collabText(from, content) : content;
    const r = await runAgent({ agent, history: st.history, userContent: promptContent, kb, notes, mcpCfg, send, signal: taskQueue.controllers.get(group.id)?.signal, opts: { collabHint: group.collabHint } });
    st.history.push(...r.messages);
    // 限制历史长度
    const max = 40;
    if (st.history.length > max) {
      // 保持 tool 消息与其调用配对：截断后若以 tool/assistant 开头则继续裁
      st.history = st.history.slice(-max);
      while (st.history.length && st.history[0].role === 'tool') st.history.shift();
    }
    const noteTexts = notes.map(n => `- ${n.text}`).join('\n');
    msg.text = r.text;
    msg.model = r.model || agent.model; // 实际回答的模型（免费模型限流时可能已自动回退）
    if (noteTexts) msg.note = noteTexts;
    // 最终输出处理器：只审校「面向用户」的回复（from 为空），角色间协同消息（from 不为空）不经过 Humanizer；
    // 已经装备 humanizer-zh 的角色本身输出就按技能要求写，不重复审校。
    const alreadyHumanized = (agent.skills || []).includes(HUMANIZE_SKILL);
    if (!from && group.finalize !== false && !alreadyHumanized && shouldFinalize(msg.text)) {
      broadcast(group.id, { type: 'finalizing', agentId: agent.id, messageId: msg.id });
      try {
        const h = await humanizeFinal(msg.text);
        if (h.text && h.text !== msg.text.trim()) {
          msg.text = h.text;
          msg.humanized = true;
          msg.humanizedModel = h.model;
          broadcast(group.id, { type: 'message_update', agentId: agent.id, messageId: msg.id, text: msg.text, humanized: true, model: h.model });
        }
      } catch (e) { msg.finalizeError = e.message; } // 审校失败保留原文
    }
    msg.live = false;
    st.busy = false;
    broadcast(group.id, { type: 'done', agentId: agent.id, messageId: msg.id, model: msg.model });
    saveGroup(group);

    // 协同派发
    const markers = extractSendMarkers(r.text);
    const agents = store.listAgents();
    for (const mk of markers) {
      const target = agents.find(a => a.id === mk.to || a.name === mk.to);
      if (!target || target.id === agent.id) continue;
      enqueueCollab({ group, agent: target, content: mk.text, from: agent });
    }
    broadcast(group.id, { type: 'status', agentId: agent.id, state: 'idle' });
  } catch (e) {
    msg.live = false; msg.error = e.message; msg.text = msg.text || ''; st.busy = false;
    broadcast(group.id, { type: 'error', agentId: agent.id, messageId: msg.id, error: e.message });
    broadcast(group.id, { type: 'status', agentId: agent.id, state: 'idle' });
    saveGroup(group);
  } finally {
    st.busy = false;
    if (check()) { st.queue = []; st.busy = false; }
    else if (st.queue?.length) {
      const next = st.queue.shift();
      setTimeout(() => runAgentInGroup({ group, agent, content: next.content, from: next.from, taskQueue }), 0);
    }
  }
}

/** 任务队列：按组串行执行（保证协同顺序、避免并发写冲突） */
function makeTaskQueue() {
  const q = []; const collab = []; const cancelled = new Set(); const controllers = new Map(); let running = false;
  const enqueue = item => { q.push(item); pump(); };
  const pump = async () => {
    if (running) return; running = true;
    while (q.length || collab.length) {
      // 协同消息优先；但刚产生协同的组会稍后回到主队列
      const it = collab.length ? collab.shift() : q.shift();
      const g = it.group;
      if (cancelled.has(g.id)) continue;
      const ctrl = new AbortCtl();
      controllers.set(g.id, ctrl);
      await runAgentInGroup({ group: g, agent: it.agent, content: it.content, from: it.from, taskQueue: queue });
      controllers.delete(g.id);
    }
    running = false;
  };
  const queue = { enqueue, collab, cancelled, controllers, pump };
  return queue;
}
const tq = makeTaskQueue();
/** 协同消息优先插队，在主流程串行队列中优先执行 */
function enqueueCollab(item) { tq.collab.push(item); tq.pump(); }

const emit = broadcast;

/** 处理一条用户消息：@指定角色 或 默认发给 group.leadAgent */
function routeUserMessage(group, text) {
  const agents = store.listAgents(group.industry || undefined);
  const targets = parseMentions(text, agents);
  // @所有人
  if (/@所有人|@all/i.test(text)) return agents;
  if (targets.length) return targets;
  const lead = group.leadAgent && agents.find(a => a.id === group.leadAgent);
  if (lead) return [lead];
  // 没有主导者 → 第一轮由 PM 或第一个 agent 回复
  return agents.slice(0, 1);
}

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p.startsWith('/api/')) return await api(req, res, p, url);
    // 静态文件（src/web/dist）
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    let file = path.join(DIST, p === '/' ? 'index.html' : decodeURIComponent(p));
    if (!file.startsWith(DIST)) return sendJson(res, 403, { error: 'forbidden' });
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<h3>前端尚未构建：请先执行 pnpm --dir src/web install && pnpm --dir src/web build（开发模式请访问 Vite 5177 端口）</h3>'); }
    const ext = path.extname(file);
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' }[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime + (mime.startsWith('text') || mime === 'application/json' ? '; charset=utf-8' : ''), 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=86400' });
    fs.createReadStream(file).pipe(res);
    return;
  } catch (e) {
    if (!res.headersSent) sendJson(res, e.status || 500, { error: e.message });
    else res.end();
  }
});

async function api(req, res, p, url) {
  const m = req.method;
  // ---- 健康 / 配置 ----
  if (p === '/api/health') return sendJson(res, 200, { ok: true, gateway: llm.GATEWAY_URL, time: Date.now() });
  if (p === '/api/models' && m === 'GET') {
    const list = await llm.listModels();
    return sendJson(res, 200, {
      models: list.all, freeModels: list.free, localModels: list.local,
      claudeCode: llm.claudeCodeModels(), defaultModel: llm.defaultModel(),
      fallback: llm.fallbackModels(''), gateway: llm.GATEWAY_URL,
    });
  }
  if (p === '/api/team-template' && m === 'GET') return sendJson(res, 200, TEAM_TEMPLATE);

  // ---- 模型剩余额度（书生 / 云知声 / 七牛，Cookie 存于本地 data/profiles/quota.json，不入库） ----
  if (p === '/api/quota' && m === 'GET') {
    return sendJson(res, 200, await quota.getQuota({ force: url.searchParams.get('refresh') === '1' }));
  }
  if (p === '/api/quota/config' && m === 'GET') return sendJson(res, 200, quota.publicConfig());
  if (p === '/api/quota/config' && m === 'PUT') return sendJson(res, 200, quota.saveConfig(await readBody(req)));

  // ---- Agents ----
  if (p === '/api/agents' && m === 'GET') {
    const ind = url.searchParams.get('industry');
    return sendJson(res, 200, { agents: store.listAgents(ind || undefined) });
  }
  if (p === '/api/agents' && m === 'POST') {
    const a = await readBody(req);
    if (!a.name || !a.role) return sendJson(res, 400, { error: 'name / role 必填' });
    const oldId = a.oldId; delete a.oldId;
    // 行业内新建默认可自动生成 id；全局 id 冲突时加行业前缀
    if (!a.id) { const base = store.slug(a.id || a.role); a.id = store.agentExists(base) ? store.slug(`${a.industry || 'ind'}-${base}`) : base; }
    if (store.agentExists(a.id)) return sendJson(res, 409, { error: '角色 id 已存在：' + a.id });
    if (a.industry) store.addIndustryMember(a.industry, a.id);
    if (oldId && oldId !== a.id) await migrateGroupAgent(oldId, a.id);
    return sendJson(res, 200, { agent: store.saveAgent({ ...defaults(), ...a }, oldId) });
  }
  let mm = p.match(/^\/api\/agents\/([\w-]+)$/);
  if (mm) {
    const id = mm[1];
    if (m === 'GET') return sendJson(res, 200, { agent: store.getAgent(id) });
    if (m === 'PUT') {
      const a = await readBody(req); const oldId = a.oldId; delete a.oldId;
      const merged = { ...store.getAgent(id), ...a, id: a.id || id };
      if (merged.id !== id) await migrateGroupAgent(id, merged.id);
      return sendJson(res, 200, { agent: store.saveAgent(merged, id) });
    }
    if (m === 'DELETE') {
      const used = store.industriesUsingAgent(id);
      if (used.length) return sendJson(res, 409, { error: `角色被行业「${used.map(x => x.name).join('、')}」使用，请先从行业移除` });
      store.deleteAgent(id); return sendJson(res, 200, { ok: true });
    }
  }
  if (p === '/api/agents/test' && m === 'POST') {
    const a = await readBody(req);
    const r = await llm.chat({ model: a.model, system: store.buildSystemPrompt({ ...defaults(), ...a }), messages: [{ role: 'user', content: a.testInput || '你好，请用一句话介绍你自己' }], maxTokens: 300, temperature: a.temperature ?? 0.7 });
    return sendJson(res, 200, { text: r.text, protocol: r.protocol, model: r.model, requestedModel: r.requestedModel, fallback: r.fallback });
  }

  // ---- Industries ----
  if (p === '/api/industries' && m === 'GET') return sendJson(res, 200, { industries: store.listIndustries() });
  if (p === '/api/industries' && m === 'POST') {
    const b = await readBody(req);
    if (!b.name) return sendJson(res, 400, { error: 'name 必填' });
    const all = store.listIndustries();
    let id = store.slug(b.id || b.name); if (all.some(x => x.id === id)) id = id + '-' + Math.random().toString(36).slice(2, 5);
    const ind = { id, name: b.name, icon: b.icon || '🏭', description: b.description || '', color: b.color || '#f08a24', memberIds: b.memberIds || [], leadAgent: b.leadAgent || (b.memberIds || [])[0] || '', kb: b.kb || '', order: (b.order ?? all.length) + 1 };
    all.push(ind); store.saveIndustries(all);
    return sendJson(res, 200, { industry: ind });
  }
  mm = p.match(/^\/api\/industries\/([\w-]+)$/);
  if (mm) {
    const all = store.listIndustries();
    const i = all.findIndex(x => x.id === mm[1]);
    if (i < 0) return sendJson(res, 404, { error: '行业不存在' });
    if (m === 'GET') return sendJson(res, 200, { industry: all[i] });
    if (m === 'PUT') {
      const b = await readBody(req); delete b.id;
      all[i] = { ...all[i], ...b };
      store.saveIndustries(all);
      return sendJson(res, 200, { industry: all[i] });
    }
    if (m === 'DELETE') { all.splice(i, 1); store.saveIndustries(all); return sendJson(res, 200, { ok: true }); }
  }
  mm = p.match(/^\/api\/industries\/([\w-]+)\/kb$/);
  if (mm) {
    if (m === 'GET') return sendJson(res, 200, { content: readIndustryKb(mm[1]) });
    if (m === 'PUT') { const b = await readBody(req); const f = industryKbFile(mm[1]); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(b.content || ''), 'utf8'); return sendJson(res, 200, { ok: true }); }
  }

  // ---- MCP ----
  if (p === '/api/mcp' && m === 'GET') return sendJson(res, 200, mergeMcpTools(store.getMcp()));
  if (p === '/api/mcp/refresh' && m === 'POST') {
    const cfg = store.getMcp(); let changed = false;
    for (const [key, s] of Object.entries(cfg.servers)) {
      if (s.builtin || !s.enabled || !s.command) continue;
      try { const tools = (await mcp.listTools(key, s)).map(t => t.name); if (JSON.stringify(tools) !== JSON.stringify(s.tools)) { s.tools = tools; changed = true; } } catch (e) { s.lastError = e.message; }
    }
    if (changed) store.saveMcp(cfg);
    return sendJson(res, 200, mergeMcpTools(cfg));
  }
  if (p === '/api/mcp' && m === 'PUT') return sendJson(res, 200, store.saveMcp(await readBody(req)));
  if (p === '/api/mcp/test' && m === 'POST') {
    const { key } = await readBody(req);
    const cfg = store.getMcp().servers[key];
    if (!cfg) return sendJson(res, 404, { error: '服务器不存在' });
    if (cfg.builtin) return sendJson(res, 200, { ok: true, tools: cfg.tools.map(n => ({ name: n, description: '内置' })) });
    try {
      const tools = await mcp.listTools(key, cfg);
      cfg.tools = tools.map(t => t.name);
      const all = store.getMcp(); all.servers = { ...all.servers, [key]: cfg }; store.saveMcp(all);
      return sendJson(res, 200, { ok: true, tools: tools.map(t => ({ name: t.name, description: t.description })) });
    } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
  }

  // ---- 技能（SKILL.md） ----
  if (p === '/api/skills' && m === 'GET') return sendJson(res, 200, { skills: store.listSkills(), dirs: store.SKILL_DIRS.map(d => path.relative(store.ROOT, d)) });
  mm = p.match(/^\/api\/skills\/([\w.-]+)$/);
  if (mm && m === 'GET') {
    const s = store.getSkill(mm[1]);
    if (!s) return sendJson(res, 404, { error: '技能不存在：' + mm[1] });
    return sendJson(res, 200, { skill: s });
  }
  // 批量为角色启用/停用某个技能：body { enabled: true|false, agentIds?: [] }，不传 agentIds 表示全部角色
  mm = p.match(/^\/api\/skills\/([\w.-]+)\/apply$/);
  if (mm && m === 'POST') {
    const sk = store.getSkill(mm[1]);
    if (!sk) return sendJson(res, 404, { error: '技能不存在：' + mm[1] });
    const id = sk.id; // 统一用技能目录 id 存档
    const b = await readBody(req);
    const enabled = b.enabled !== false;
    const only = Array.isArray(b.agentIds) && b.agentIds.length ? new Set(b.agentIds) : null;
    const agents = store.listAgents();
    let changed = 0;
    for (const a of agents) {
      if (only && !only.has(a.id)) continue;
      const list = Array.isArray(a.skills) ? [...a.skills] : [];
      const has = list.includes(id) || list.includes(sk.name);
      if (enabled && !has) { list.push(id); store.saveAgent({ ...a, skills: list }); changed++; }
      else if (!enabled && has) { store.saveAgent({ ...a, skills: list.filter(x => x !== id && x !== sk.name) }); changed++; }
    }
    return sendJson(res, 200, { ok: true, changed, total: only ? only.size : agents.length });
  }

  // ---- 知识库 ----
  if (p === '/api/kb' && m === 'GET') return sendJson(res, 200, { content: readKb() });
  if (p === '/api/kb' && m === 'PUT') { const b = await readBody(req); fs.writeFileSync(path.join(store.DATA_DIR, 'kb.md'), String(b.content || ''), 'utf8'); return sendJson(res, 200, { ok: true }); }

  // ---- 全局交流规范（所有角色共享的 Communication Policy） ----
  if (p === '/api/communication-policy' && m === 'GET') return sendJson(res, 200, { content: store.readCommunicationPolicy() });
  if (p === '/api/communication-policy' && m === 'PUT') {
    const b = await readBody(req);
    store.saveCommunicationPolicy(String(b.content || ''));
    return sendJson(res, 200, { ok: true });
  }

  // ---- 最终输出处理器：只对面向用户的自然语言文档做 Humanizer 审校（手动调用；对话自动审校由会话的 finalize 开关控制） ----
  if (p === '/api/humanize' && m === 'POST') {
    const b = await readBody(req);
    const text = String(b.text || '').trim();
    if (!text) return sendJson(res, 400, { error: 'text 不能为空' });
    try {
      const h = await humanizeFinal(text, { model: b.model || undefined });
      return sendJson(res, 200, { text: h.text, model: h.model });
    } catch (e) { return sendJson(res, 502, { error: '最终输出审校失败：' + e.message }); }
  }

  // ---- 白板 / 沙盒 ----
  if (p === '/api/notes' && m === 'GET') return sendJson(res, 200, { notes: getNotes() });
  if (p === '/api/sandbox' && m === 'GET') {
    const files = [];
    const walk = (d, base = d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const full = path.join(d, e.name); if (e.isDirectory()) walk(full, base); else files.push({ path: path.relative(base, full).replace(/\\/g, '/'), size: fs.statSync(full).size, mtime: fs.statSync(full).mtimeMs }); } };
    walk(SANDBOX);
    return sendJson(res, 200, { files: files.sort((a, b) => b.mtime - a.mtime) });
  }
  mm = p.match(/^\/api\/sandbox\/file$/);
  if (mm && m === 'GET') {
    const rel = String(url.searchParams.get('path') || '');
    const full = path.resolve(SANDBOX, rel);
    if (full !== SANDBOX && !full.startsWith(SANDBOX + path.sep)) return sendJson(res, 403, { error: '路径越界' });
    if (!fs.existsSync(full)) return sendJson(res, 404, { error: '文件不存在' });
    return sendJson(res, 200, { path: rel, content: fs.readFileSync(full, 'utf8').slice(0, 100000) });
  }

  // ---- 投喂系统 ----
  if (p === '/api/feeding' && m === 'GET') {
    const agentId = url.searchParams.get('agentId') || '';
    return sendJson(res, 200, feeding.getOverview(agentId));
  }
  if (p === '/api/feeding/feed' && m === 'POST') {
    const b = await readBody(req);
    try { return sendJson(res, 200, feeding.feed({ agentId: b.agentId, foodId: b.foodId, from: b.from || '你' })); }
    catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  if (p === '/api/feeding/reset' && m === 'POST') {
    const b = await readBody(req);
    return sendJson(res, 200, feeding.resetFeeding(b.agentId));
  }

  // ---- 地图互动：角色走动碰到其他角色时的性格化反馈 ----
  if (p === '/api/map/touch' && m === 'POST') {
    const b = await readBody(req);
    try { return sendJson(res, 200, map.touch({ agentId: b.agentId, fromId: b.fromId || 'player', fromName: b.fromName || '你' })); }
    catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
  }
  if (p === '/api/map/state' && m === 'GET') {
    return sendJson(res, 200, { touches: map.getMapState(url.searchParams.get('agentId') || '') });
  }

  // ---- 会话组 ----
  if (p === '/api/groups' && m === 'GET') {
    const groups = store.listSessions().map(g => {
      const last = g.messages.length ? publicGroup(g).messages.slice(-1)[0] : null;
      return { id: g.id, industry: g.industry || '', title: g.title, leadAgent: g.leadAgent, memberIds: g.memberIds, updatedAt: g.updatedAt, count: g.messages.length, members: (g.memberIds || []).length, preview: last ? (last.role === 'user' ? last.content : last.text || '').slice(0, 60) : '' };
    }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return sendJson(res, 200, { groups });
  }
  if (p === '/api/groups' && m === 'POST') {
    const b = await readBody(req);
    const group = createGroup(b);
    if (group.industry) group.kb = 'industry';
    saveGroup(group);
    return sendJson(res, 200, { group: publicGroup(group) });
  }
  mm = p.match(/^\/api\/groups\/([\w-]+)$/);
  if (mm) {
    const group = store.getSession(mm[1]);
    if (!group) return sendJson(res, 404, { error: '会话不存在' });
    if (m === 'GET') return sendJson(res, 200, { group: publicGroup(group) });
    if (m === 'PATCH') {
      const b = await readBody(req);
      if (b.title !== undefined) group.title = b.title;
      if (b.leadAgent !== undefined) group.leadAgent = b.leadAgent;
      if (b.memberIds) {
        group.memberIds = b.memberIds;
        for (const id of b.memberIds) getGroupMemberState(group, id);
      }
      if (b.kb !== undefined) group.kb = b.kb;
      if (b.finalize !== undefined) group.finalize = !!b.finalize;
      saveGroup(group);
      return sendJson(res, 200, { group: publicGroup(group) });
    }
    if (m === 'DELETE') {
      tq.cancelled.add(group.id);
      tq.controllers.get(group.id)?.abort();
      store.deleteSession(group.id);
      return sendJson(res, 200, { ok: true });
    }
  }
  mm = p.match(/^\/api\/groups\/([\w-]+)\/(messages|stream|stop|reset|summary)$/);
  if (mm) {
    const group = store.getSession(mm[1]);
    if (!group) return sendJson(res, 404, { error: '会话不存在' });
    const action = mm[2];
    if (action === 'stream' && m === 'GET') return sseSub(req, res, group.id);
    if (action === 'messages' && m === 'POST') {
      const b = await readBody(req);
      const text = String(b.text || '').trim();
      if (!text) return sendJson(res, 400, { error: '消息为空' });
      const userMsg = { id: store.uid('m'), role: 'user', content: text, at: Date.now() };
      group.messages.push(userMsg);
      if ((group.title || '新会话') === '新会话' && text.length <= 30) group.title = text.replace(/\s+/g, ' ').slice(0, 24);
      group.updatedAt = Date.now();
      saveGroup(group);
      broadcast(group.id, { type: 'message', message: userMsg });
      const targets = routeUserMessage(group, text);
      for (const a of targets) tq.enqueue({ group, agent: a, content: text, from: null });
      return sendJson(res, 200, { ok: true, targets: targets.map(a => a.id) });
    }
    if (action === 'stop') {
      tq.cancelled.add(group.id);
      tq.controllers.get(group.id)?.abort();
      // 清空排队
      for (const id of group.memberIds) { const st = group.members[id]; if (st && !st.busy) st.queue = []; }
      setTimeout(() => tq.cancelled.delete(group.id), 1500);
      broadcast(group.id, { type: 'stopped' });
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'reset') {
      for (const id of Object.keys(group.members)) group.members[id] = { history: [], messages: [] };
      group.messages = [];
      group.summary = '';
      saveGroup(group);
      return sendJson(res, 200, { ok: true });
    }
    // 汇总：让主导角色或指定角色总结对话
    if (action === 'summary' && m === 'POST') {
      const b = await readBody(req);
      const agents = store.listAgents(group.industry || undefined);
      const agent = agents.find(a => a.id === (b.agentId || group.leadAgent)) || agents[0];
      if (!agent) return sendJson(res, 400, { error: '没有可用角色' });
      const target = store.getSession(group.id); // 重新获取引用
      const msgs = publicGroup(target).messages.map(x => {
        const who = x.role === 'user' ? '用户' : (agents.find(a => a.id === x.agentId)?.name || x.agentId);
        return `${who}：${x.text}`;
      }).join('\n\n').slice(-16000);
      if (!msgs) return sendJson(res, 400, { error: '对话为空' });
      const userMsg = { id: store.uid('m'), role: 'user', content: b.ask || '请把以上团队讨论汇总成一份结论：关键决策、待办事项（负责人）、未决问题。', at: Date.now(), internal: false };
      target.messages.push(userMsg);
      broadcast(target.id, { type: 'message', message: userMsg });
      tq.enqueue({ group: target, agent, content: `以下是本会话中所有成员与用户的对话记录，请据此完成任务：\n\n${msgs}\n\n任务：${userMsg.content}`, from: null });
      saveGroup(target);
      return sendJson(res, 200, { ok: true });
    }
  }

  return sendJson(res, 404, { error: 'Not found: ' + p });
}

function sseSub(req, res, groupId) {
  // 注意：Node 14 下 SSE 连接断开检测不稳定（req 的 close/aborted 会在请求体读完时就触发），
  // 这里只通过写入失败 / socket destroyed 清理订阅
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  try { req.resume(); } catch {}
  res.write(': connected\n\n');
  let closed = false;
  const unsub = subscribe(groupId, ev => {
    if (closed) return;
    if (res.destroyed || res.socket?.destroyed) { cleanup(); return; }
    try { res.write(`data: ${JSON.stringify(ev)}\n\n`); } catch { cleanup(); }
  });
  const hb = setInterval(() => {
    if (closed) return;
    if (res.destroyed || res.socket?.destroyed) { cleanup(); return; }
    try { res.write(': ping\n\n'); } catch { cleanup(); }
  }, 15000);
  function cleanup() { if (closed) return; closed = true; clearInterval(hb); unsub(); }
  res.on('error', cleanup);
  res.on('close', () => { if (res.destroyed) cleanup(); });
}

/** 内存里的 MCP 会话缓存了最新 tools，读取配置时合并进来，保证前端/角色看到的工具列表一致 */
function mergeMcpTools(cfg) {
  for (const s of Object.values(cfg.servers || {})) {
    const m = mcp.cachedTools(s); if (m) s.tools = m;
  }
  return cfg;
}
function readKb() { try { return fs.readFileSync(path.join(store.DATA_DIR, 'kb.md'), 'utf8'); } catch { return ''; } }

function defaults() {
  return { avatar: '🤖', color: '#6366f1', vehicle: '', tools: [], mcpServers: [], skills: [], persona: '', catchphrase: '', greeting: '', promptTemplate: '', model: llm.defaultModel(), temperature: MODELS.params?.temperature ?? 0.7, maxTokens: MODELS.params?.maxTokens ?? 2048, order: 50 };
}

// 行业知识库：公开行业在 data/kb/<id>.md（入库）；私有行业包的知识库放 data/profiles/kb/<id>.md（已 gitignore）
function industryKbFile(id) {
  const ind = store.getIndustry(id);
  const name = (ind?.id || 'unknown') + '.md';
  const pub = path.join(store.DATA_DIR, 'kb', name);
  const priv = path.join(store.PROFILES_DIR, 'kb', name);
  if (fs.existsSync(priv)) return priv;
  if (fs.existsSync(pub)) return pub;
  let isLocal = false;
  try {
    const local = JSON.parse(fs.readFileSync(store.LOCAL_INDUSTRIES_FILE, 'utf8'));
    isLocal = Array.isArray(local) && local.some(x => x && x.id === ind?.id);
  } catch { /* 没有私有行业包文件 */ }
  return isLocal ? priv : pub;
}
function readIndustryKb(id) {
  const ind = store.getIndustry(id); if (!ind) return '';
  const f = industryKbFile(id);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
}

/** 行业成员协同提示：列出该行业可用角色 id 和名字 */
function collabHintFor(ind, agents) {
  const list = (ind.memberIds || []).map(id => agents.find(a => a.id === id)).filter(Boolean)
    .map(a => `${a.id}(${a.title || a.role} ${a.name})`).join('、');
  return `需要其他角色协作时，在回复末尾写 [[SEND:角色id|要交代的任务]]，系统会自动把任务转给该角色并让对方回复你。可用角色：${list}。`;
}

function createGroup(b) {
  const ind = b.industry ? store.getIndustry(b.industry) : null;
  const agents = store.listAgents(ind?.id);
  const memberIds = (b.memberIds?.length ? b.memberIds : (ind ? ind.memberIds : agents.map(a => a.id))).filter(id => agents.some(a => a.id === id));
  // 协同提示按行业成员生成（非软件行业不能沿用软件团队的角色列表）
  const collabHint = ind ? collabHintFor(ind, agents) : (b.collabHint || TEAM_TEMPLATE.collabHint || '');
  if (ind) ind.collabHint = collabHint;
  const group = { id: store.uid('g'), industry: ind?.id || '', title: b.title || '新会话', leadAgent: b.leadAgent || ind?.leadAgent || 'pm', memberIds, members: {}, kb: b.kb || '', finalize: b.finalize !== false, collabHint, messages: [], createdAt: Date.now(), updatedAt: Date.now() };
  for (const id of memberIds) group.members[id] = { history: [], messages: [] };
  return group;
}

/** 会话按消息 id 聚合，再按 group.messages 顺序返回 */
function publicGroup(group) {
  const all = {};
  for (const st of Object.values(group.members)) for (const m of st.messages) all[m.id] = m;
  const messages = group.messages.map(id => all[id]).filter(Boolean).map(m => ({ ...m, steps: m.steps || [] }));
  return { id: group.id, industry: group.industry || '', title: group.title, leadAgent: group.leadAgent, memberIds: group.memberIds, kb: group.kb, finalize: group.finalize !== false, createdAt: group.createdAt, updatedAt: group.updatedAt, messages };
}

async function migrateGroupAgent(oldId, newId) {
  for (const g of store.listSessions()) {
    if (g.memberIds.includes(oldId)) { g.memberIds = g.memberIds.map(x => (x === oldId ? newId : x)); g.members[newId] = g.members[oldId] || { history: [], messages: [] }; delete g.members[oldId]; }
    if (g.leadAgent === oldId) g.leadAgent = newId;
    store.saveSession(g);
  }
}

server.listen(PORT, () => {
  console.log(`[pixel-team-office] 后端已启动 http://localhost:${PORT}  网关=${llm.GATEWAY_URL}`);
});
process.on('SIGINT', () => { mcp.closeAll().finally(() => process.exit(0)); });
