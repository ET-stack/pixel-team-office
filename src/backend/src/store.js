// 数据存储：agents / mcp 配置 / 会话（JSON 文件）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// src/backend/src → 项目根目录（向上三级）
export const ROOT = path.resolve(__dirname, '../../..');
// 公开种子数据（入库，可提交）
export const DATA_DIR = process.env.TEAM_DATA_DIR || path.join(ROOT, 'data');
// 私有数据目录（个人画像 / 聊天记录 / Cookie / 本地行业包 / 认知日志等）：
// 整个 data/profiles/ 已被 .gitignore 忽略；首次运行若不存在，会从 data/profiles.example/ 复制占位示例。
export const PROFILES_DIR = process.env.TEAM_PROFILES_DIR || path.join(DATA_DIR, 'profiles');
const PROFILES_EXAMPLE_DIR = path.join(DATA_DIR, 'profiles.example');
export const AGENTS_DIR = path.join(DATA_DIR, 'agents');
export const PRIVATE_AGENTS_DIR = path.join(PROFILES_DIR, 'agents');
const SESS_FILE = path.join(PROFILES_DIR, 'sessions.json');
const MCP_FILE = path.join(DATA_DIR, 'mcp.json');

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}
/** 首次运行：私有数据目录不存在时，用 profiles.example 的占位示例初始化；已存在则绝不覆盖 */
export function seedProfilesIfMissing() {
  if (fs.existsSync(PROFILES_DIR) || !fs.existsSync(PROFILES_EXAMPLE_DIR)) return false;
  copyDirRecursive(PROFILES_EXAMPLE_DIR, PROFILES_DIR);
  return true;
}
seedProfilesIfMissing();

fs.mkdirSync(AGENTS_DIR, { recursive: true });
fs.mkdirSync(PRIVATE_AGENTS_DIR, { recursive: true });

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '').slice(0, 32) || ('a' + Date.now().toString(36));
export const uid = (p = '') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- Industries（行业包） ----------
// 公开行业包放 data/industries.json（入库）；个人/自定义行业包放 data/profiles/industries.local.json（私有，已 gitignore），读取时按 id 合并
export const INDUSTRIES_FILE = path.join(DATA_DIR, 'industries.json');
export const LOCAL_INDUSTRIES_FILE = path.join(PROFILES_DIR, 'industries.local.json');
export function listIndustries() {
  const base = readJson(INDUSTRIES_FILE, []);
  const local = readJson(LOCAL_INDUSTRIES_FILE, []);
  const seen = new Set(base.map(x => x.id));
  return [...base, ...(Array.isArray(local) ? local : []).filter(x => x && !seen.has(x.id))];
}
export function getIndustry(id) { return listIndustries().find(x => x.id === id) || null; }
export function saveIndustries(list) {
  // 写回时按 id 拆分：本地私有文件里已有的行业继续写回私有文件，其余写回公开文件
  const local = readJson(LOCAL_INDUSTRIES_FILE, []);
  const localIds = new Set((Array.isArray(local) ? local : []).map(x => x.id));
  const base = [], priv = [];
  for (const x of list || []) (localIds.has(x.id) ? priv : base).push(x);
  writeJson(INDUSTRIES_FILE, base);
  if (localIds.size || priv.length) writeJson(LOCAL_INDUSTRIES_FILE, priv);
  return list;
}
/** 角色被哪些行业引用（决定是否允许删除） */
export function industriesUsingAgent(id) { return listIndustries().filter(x => (x.memberIds || []).includes(id)); }
export function addIndustryMember(indId, agentId) {
  const all = listIndustries(); const ind = all.find(x => x.id === indId);
  if (ind && !ind.memberIds.includes(agentId)) { ind.memberIds.push(agentId); saveIndustries(all); }
}
export function agentExists(id) { return Boolean(findAgentFile(id)); }
function findAgentFile(id) {
  const f = String(id || '') + '.json';
  if (!id) return null;
  for (const dir of [PRIVATE_AGENTS_DIR, AGENTS_DIR]) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
function listAgentFiles() {
  const files = [];
  for (const dir of [PRIVATE_AGENTS_DIR, AGENTS_DIR]) {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isFile() && e.name.endsWith('.json')) files.push(path.join(dir, e.name));
      }
    } catch { /* 目录不存在时忽略 */ }
  }
  return files;
}

// ---------- Agents ----------
// 公开角色在 data/agents/（入库）；个人/私有画像角色在 data/profiles/agents/（已 gitignore）。
// 同 id 时私有目录优先，便于在不改公开种子数据的前提下做本地覆盖。
export function listAgents(industryId) {
  const map = new Map();
  for (const file of listAgentFiles()) {
    const a = readJson(file, null);
    if (!a || !a.id) continue;
    const isPrivate = path.dirname(file) === PRIVATE_AGENTS_DIR;
    if (!map.has(a.id) || isPrivate) map.set(a.id, a);
  }
  let list = [...map.values()]
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.id.localeCompare(b.id));
  const ind = getIndustry(industryId);
  if (ind) list = list.filter(a => !a.industry || a.industry === ind.id || ind.memberIds.includes(a.id));
  return list;
}
export function getAgent(id) {
  const map = new Map();
  for (const file of listAgentFiles()) {
    const a = readJson(file, null);
    if (!a || !a.id) continue;
    const isPrivate = path.dirname(file) === PRIVATE_AGENTS_DIR;
    if (!map.has(a.id) || isPrivate) map.set(a.id, a);
  }
  const a = map.get(id);
  if (!a) throw Object.assign(new Error('Agent 不存在：' + id), { status: 404 });
  return a;
}
export function saveAgent(a, oldId) {
  if (!a.id) a.id = slug(a.role || a.name);
  // 写入位置规则：已有私有副本 → 写私有；编辑已有公开角色 → 写公开；
  // 新建角色默认写私有目录，避免把个人新增内容误提交到 GitHub。
  const privateOld = oldId ? fs.existsSync(path.join(PRIVATE_AGENTS_DIR, oldId + '.json')) : false;
  const publicOld = oldId ? fs.existsSync(path.join(AGENTS_DIR, oldId + '.json')) : false;
  const hasPrivate = fs.existsSync(path.join(PRIVATE_AGENTS_DIR, a.id + '.json'));
  const hasPublic = fs.existsSync(path.join(AGENTS_DIR, a.id + '.json'));
  let dir = PRIVATE_AGENTS_DIR;
  if (privateOld) dir = PRIVATE_AGENTS_DIR;
  else if (publicOld) dir = AGENTS_DIR;
  else if (hasPrivate) dir = PRIVATE_AGENTS_DIR;
  else if (hasPublic) dir = AGENTS_DIR;
  writeJson(path.join(dir, a.id + '.json'), a);
  if (oldId && oldId !== a.id) {
    fs.rmSync(path.join(AGENTS_DIR, oldId + '.json'), { force: true });
    fs.rmSync(path.join(PRIVATE_AGENTS_DIR, oldId + '.json'), { force: true });
  }
  return a;
}
export function deleteAgent(id) {
  fs.rmSync(path.join(AGENTS_DIR, id + '.json'), { force: true });
  fs.rmSync(path.join(PRIVATE_AGENTS_DIR, id + '.json'), { force: true });
}

// ---------- MCP ----------
export function getMcp() { return readJson(MCP_FILE, { servers: {} }); }
export function saveMcp(cfg) { writeJson(MCP_FILE, cfg); return cfg; }

// ---------- Skills（技能：SKILL.md，兼容 npx skills add / Claude Code Agent Skills 格式） ----------
// 技能目录：项目根 .agents/skills（npx skills add 的安装位置）、.claude/skills（兼容旧位置）、data/skills（自建）
export const SKILL_DIRS = [
  path.join(ROOT, '.agents', 'skills'),
  path.join(ROOT, '.claude', 'skills'),
  path.join(DATA_DIR, 'skills'),
];
const SKILL_LOCK_FILE = path.join(ROOT, 'skills-lock.json');
const SKILL_MAX_CHARS = 30000; // 单个技能注入系统提示词的最大字符数，避免提示词爆炸

/** 解析 SKILL.md 的 YAML front matter（只取顶层 key: value 与顶层的兄弟字段） */
function parseSkillFrontmatter(text) {
  const raw = String(text || '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!m) return { data: {}, body: raw.trim() };
  const data = {};
  let curKey = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || /^\s/.test(line)) {
      // 续行（多行 description / 嵌套 metadata）简化处理：只拼接顶层标量的续行
      if (curKey && /^\s+[^-\s]/.test(line) && typeof data[curKey] === 'string') data[curKey] += (data[curKey] ? ' ' : '') + line.trim();
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) { curKey = null; continue; }
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    data[kv[1]] = v;
    curKey = v === '' ? null : kv[1];
  }
  return { data, body: raw.slice(m[0].length).trim() };
}

function skillSources() {
  try { return JSON.parse(fs.readFileSync(SKILL_LOCK_FILE, 'utf8')).skills || {}; } catch { return {}; }
}

/** 列出所有已安装技能（按 id 去重，靠前目录优先）：不含正文 */
export function listSkills() {
  const lock = skillSources();
  const seen = new Map();
  for (const dir of SKILL_DIRS) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const id = e.name;
      if (seen.has(id)) continue;
      const file = path.join(dir, id, 'SKILL.md');
      if (!fs.existsSync(file)) continue;
      let raw = '';
      try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const { data, body } = parseSkillFrontmatter(raw);
      const firstLine = body.split(/\r?\n/).find(l => l.trim() && !/^#/.test(l.trim())) || '';
      const desc = data.description || (data.metadata && typeof data.metadata === 'string' ? data.metadata : '') || firstLine.slice(0, 120);
      seen.set(id, {
        id, name: data.name || id, description: desc,
        source: lock[id]?.source || '', version: lock[id]?.commit ? String(lock[id].commit).slice(0, 7) : (data.version || ''),
        path: path.relative(ROOT, file).replace(/\\/g, '/'),
        size: raw.length, chars: body.length,
      });
    }
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** 读取单个技能（含 SKILL.md 正文，去掉 front matter） */
export function getSkill(id) {
  // 防止路径穿越：只允许 listSkills 里出现的 id
  const meta = listSkills().find(s => s.id === id || s.name === id);
  if (!meta) return null;
  const file = path.join(ROOT, meta.path);
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const { body } = parseSkillFrontmatter(raw);
  return { ...meta, content: body };
}

/** 把角色装备的技能拼成系统提示词片段 */
export function buildSkillPrompt(agent) {
  const ids = Array.isArray(agent?.skills) ? agent.skills : [];
  if (!ids.length) return '';
  const parts = [];
  for (const id of ids) {
    const s = getSkill(id);
    if (!s) continue;
    const body = String(s.content || '').slice(0, SKILL_MAX_CHARS);
    parts.push(`【技能：${s.name}】${s.description ? '\n适用场景：' + s.description : ''}\n\n${body}`);
  }
  if (!parts.length) return '';
  return '\n\n【已装备技能】以下技能已装备给你，请在本轮回答中遵守其中适用于当前任务的规则；技能里提到的 Read/Write/Edit 等外部工具若你没有，就按技能方法直接处理当前对话文本，不要声称调用了工具。\n\n' + parts.join('\n\n---\n\n');
}

// ---------- 全局交流规范（Communication Policy：所有角色共享，注入每个角色的系统提示词） ----------
export const POLICY_FILE = path.join(DATA_DIR, 'communication-policy.md');
export function readCommunicationPolicy() { try { return fs.readFileSync(POLICY_FILE, 'utf8'); } catch { return ''; } }
export function saveCommunicationPolicy(text) { fs.writeFileSync(POLICY_FILE, String(text ?? ''), 'utf8'); return true; }

// ---------- 角色认知系统（十维：长期记忆/经历/情绪/价值观/好奇心/自我认知/成长/独立思考/社交关系/时间感知） ----------
// 每个角色一份静态认知档案 cognition/<agentId>.md + 一份动态认知日志 cognition/<agentId>.journal.jsonl（update_self 工具追加）
// 属于个人画像数据，存放在私有目录 data/profiles/cognition/（已 gitignore）
export const COGNITION_DIR = path.join(PROFILES_DIR, 'cognition');
export function cognitionFile(agentId) { return path.join(COGNITION_DIR, String(agentId || '') + '.md'); }
export function cognitionJournalFile(agentId) { return path.join(COGNITION_DIR, String(agentId || '') + '.journal.jsonl'); }
export function appendCognitionJournal(agentId, type, content) {
  const id = String(agentId || '').trim();
  if (!id) return null;
  fs.mkdirSync(COGNITION_DIR, { recursive: true });
  const now = new Date();
  const entry = {
    at: now.toISOString(),
    date: now.toLocaleString('zh-CN', { hour12: false }),
    type: String(type || '记忆').slice(0, 20),
    content: String(content || '').slice(0, 600),
  };
  fs.appendFileSync(cognitionJournalFile(id), JSON.stringify(entry) + '\n', 'utf8');
  return entry;
}
export function readCognitionJournal(agentId, limit = 12) {
  try {
    const lines = fs.readFileSync(cognitionJournalFile(agentId), 'utf8').split(/\r?\n/).filter(Boolean).slice(-limit);
    return lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
export function buildCognitionPrompt(agent) {
  const id = agent?.id;
  if (!id) return '';
  const file = cognitionFile(id);
  let text = '';
  try { if (fs.existsSync(file)) text = fs.readFileSync(file, 'utf8').trim(); } catch { text = ''; }
  if (!text) return '';
  const nowText = new Date().toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false });
  const journal = readCognitionJournal(id, 12);
  const logBlock = journal.length
    ? '\n\n【我的近期认知日志（我自己记下的最新变化，优先于上面的静态描述）】\n' + journal.map(j => `- [${j.date}] [${j.type}] ${j.content}`).join('\n')
    : '';
  return `\n\n【当前时间】${nowText}（时间感知以此为准）`
    + '\n\n【角色认知系统（十维）——你的内在自我，自然体现在想法和说话里，不要提“系统/记录/设定”】\n'
    + text + feedingStatusFor(id) + logBlock;
}
/** 投喂系统被投喂后的身体/好感状态（只读，避免和 feeding.js 循环依赖） */
function feedingStatusFor(agentId) {
  try {
    const f = path.join(PROFILES_DIR, 'feeding', 'state.json');
    if (!fs.existsSync(f)) return '';
    const st = JSON.parse(fs.readFileSync(f, 'utf8'))?.[agentId];
    if (!st) return '';
    const hours = Math.max(0, Math.min(48, (Date.now() - (st.updatedAt || Date.now())) / 3600000));
    const satiety = Math.max(0, Math.round((st.satiety ?? 30) - hours * 10));
    const mood = Math.round(st.mood ?? 55);
    const last = (st.feeds || [])[0];
    return `\n\n【当前投喂/身体状态】饱腹度 ${satiety}/100，心情 ${mood}/100，好感度 ${Math.round(st.affection ?? 60)}/100${last ? `；最近被投喂：${last.emoji || ''}${last.foodName}（${last.date || ''}，反馈 ${last.score} 分）` : '；最近还没被投喂'}。被投喂后要按人设自然反应，不要主动提“投喂系统/数值”。`;
  } catch { return ''; }
}

// ---------- Sessions ----------
let sessionsCache = null;
export function listSessions() {
  if (!sessionsCache) sessionsCache = readJson(SESS_FILE, []);
  return sessionsCache;
}
export function getSession(id) { return listSessions().find(s => s.id === id); }
export function saveSession(s) {
  const list = listSessions();
  const i = list.findIndex(x => x.id === s.id);
  if (i >= 0) list[i] = s; else list.unshift(s);
  writeJson(SESS_FILE, list);
  return s;
}
export function deleteSession(id) {
  const list = listSessions();
  const i = list.findIndex(x => x.id === id);
  if (i >= 0) { list.splice(i, 1); writeJson(SESS_FILE, list); }
}

export function buildSystemPrompt(agent, kb = '') {
  const fill = t => Object.entries({ name: agent.name, role: agent.role, title: agent.title || agent.role, persona: agent.persona || '', catchphrase: agent.catchphrase || '' })
    .reduce((s, [k, v]) => s.split('{' + k + '}').join(v), String(t || ''));
  let p = agent.promptTemplate ? fill(agent.promptTemplate) : `你叫${agent.name}，是团队的${agent.title || agent.role}。\n性格：${agent.persona || ''}`;
  if (agent.industry) {
    const ind = getIndustry(agent.industry);
    if (ind) p += `\n\n【所属行业】${ind.name}${ind.description ? '：' + ind.description : ''}。请用该行业的专业知识、术语和合规常识回答。`;
  }
  const vehicle = String(agent.vehicle || '').trim();
  if (vehicle) {
    const how = vehicle === '自行车' ? '骑自行车' : vehicle === '电动车' ? '骑电动车' : vehicle === '汽车' ? '开汽车' : `使用${vehicle}`;
    p += `\n\n【日常座驾】你的日常座驾是「${vehicle}」（${how}）。聊到通勤、出行、周末安排时可以自然带出，但不要刻意反复强调。`;
  }
  p += buildCognitionPrompt(agent);
  if (kb) p += '\n\n【团队知识库】\n' + kb;
  const policy = readCommunicationPolicy().trim();
  if (policy) p += '\n\n【全局交流规范（所有角色共享）】\n' + policy;
  p += buildSkillPrompt(agent);
  return p;
}
