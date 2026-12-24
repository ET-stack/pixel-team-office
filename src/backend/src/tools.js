// 内置工具：每个 Agent 按 tools 字段挑选可用工具
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { DATA_DIR, PROFILES_DIR, listSkills, getSkill, appendCognitionJournal } from './store.js';

export const SANDBOX = path.join(DATA_DIR, 'sandbox');
fs.mkdirSync(SANDBOX, { recursive: true });

function safePath(rel) {
  const p = path.resolve(SANDBOX, String(rel || '.'));
  if (p !== SANDBOX && !p.startsWith(SANDBOX + path.sep)) throw new Error('路径越界：只允许访问沙盒目录');
  return p;
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full).replace(/\\/g, '/');
    if (e.isDirectory()) { out.push(rel + '/'); walk(full, base, out); } else out.push(rel);
  }
  return out;
}

const notesFile = path.join(PROFILES_DIR, 'notes.json');
const readNotes = () => (fs.existsSync(notesFile) ? JSON.parse(fs.readFileSync(notesFile, 'utf8')) : []);
export const getNotes = readNotes;

export const TOOLS = {
  current_time: {
    label: '当前时间',
    desc: '获取当前日期、时间和星期',
    params: { properties: {} },
    run: () => {
      const d = new Date();
      return d.toLocaleString('zh-CN', { hour12: false }) + '（服务端时间）';
    },
  },
  calc: {
    label: '计算器',
    desc: '计算数学表达式，支持 + - * / % ** 括号',
    params: { properties: { expression: { type: 'string', description: '数学表达式，如 (1+2)*3' } }, required: ['expression'] },
    run: ({ expression }) => {
      if (!/^[\d\s+\-*/%().]+$/.test(String(expression || ''))) throw new Error('只支持数字和 + - * / % ( )');
      const r = Function(`"use strict";return (${expression})`)();
      if (typeof r !== 'number' || !isFinite(r)) throw new Error('计算结果无效');
      return String(r);
    },
  },
  search_kb: {
    label: '知识库检索',
    desc: '在团队知识库里按关键词检索（与当前对话上下文相关的片段）',
    params: { properties: { query: { type: 'string', description: '检索关键词' } }, required: ['query'] },
    run: ({ query }, ctx) => {
      const docs = ctx.kb || [];
      const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
      const hits = docs
        .map(d => ({ d, s: words.reduce((n, w) => n + (d.toLowerCase().includes(w) ? 1 : 0), 0) }))
        .filter(h => h.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 3);
      if (!hits.length) return '知识库中没有找到相关内容。';
      return hits.map(h => h.d.slice(0, 600)).join('\n---\n');
    },
  },
  write_note: {
    label: '记笔记',
    desc: '把结论记录到当前会话笔记中',
    params: { properties: { text: { type: 'string', description: '要记录的文本' } }, required: ['text'] },
    run: ({ text }, ctx) => { ctx.notes.push({ from: ctx.agent.name, text: String(text), at: Date.now() }); return '已记录到笔记'; },
  },
  update_self: {
    label: '更新认知日志',
    desc: '把本轮新产生的长期记忆、情绪变化、成长感悟、关系变化或待办，记到你自己的认知日志里；下一轮对话会自动带上最近 12 条。只在确实有新信息时调用，第一人称一句话即可。',
    params: {
      properties: {
        type: { type: 'string', description: '类别：记忆 / 情绪 / 成长 / 关系 / 计划 / 价值观' },
        content: { type: 'string', description: '要记下的一句话（第一人称，200 字以内）' },
      },
      required: ['type', 'content'],
    },
    run: ({ type, content }, ctx) => {
      const e = appendCognitionJournal(ctx.agent?.id, type, content);
      return e ? `已记入认知日志【${e.type}】：${e.content}` : '当前角色没有认知日志';
    },
  },
  read_file: {
    label: '读取文件',
    desc: '读取沙盒目录中的文件内容',
    params: { properties: { path: { type: 'string', description: '相对于沙盒的路径' } }, required: ['path'] },
    run: ({ path: p }) => {
      const full = safePath(p);
      if (!fs.existsSync(full)) throw new Error('文件不存在：' + p);
      return fs.readFileSync(full, 'utf8').slice(0, 8000);
    },
  },
  write_file: {
    label: '写入文件',
    desc: '在沙盒目录中写入文件（会创建目录并覆盖）',
    params: { properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    run: ({ path: p, content }) => {
      const full = safePath(p);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, String(content ?? ''), 'utf8');
      return `已写入沙盒文件：${p}（${String(content ?? '').length} 字符）`;
    },
  },
  list_dir: {
    label: '列出目录',
    desc: '列出沙盒目录结构',
    params: { properties: { path: { type: 'string', description: '相对路径，默认根目录' } } },
    run: ({ path: p = '.' }) => {
      const full = safePath(p);
      if (!fs.existsSync(full)) throw new Error('目录不存在');
      const list = walk(full).slice(0, 200);
      return list.length ? list.join('\n') : '（空目录）';
    },
  },
  run_cmd: {
    label: '执行命令',
    desc: '在沙盒目录中执行只读 shell 命令（node/git/ping 等，60 秒超时）',
    params: { properties: { command: { type: 'string', description: '要执行的命令' } }, required: ['command'] },
    run: ({ command }) => new Promise(resolve => {
      const cmd = String(command || '');
      const bad = /\b(rm|del|rmdir|format|shutdown|reboot|reg|sudo)\b|Remove-Item/i;
      if (!cmd.trim() || bad.test(cmd)) return resolve('已被安全策略拒绝：禁止删除/系统级命令');
      exec(cmd, { cwd: SANDBOX, timeout: 60000, windowsHide: true, maxBuffer: 200 * 1024 }, (err, out, errOut) => {
        const text = [out, errOut].filter(Boolean).join('\n').trim().slice(0, 4000);
        resolve((err ? `[退出码 ${err.code ?? '超时'}] ` : '') + (text || '（无输出）'));
      });
    }),
  },
  read_skill: {
    label: '读取技能',
    desc: '读取已安装技能（SKILL.md）的完整说明；不传 name 时列出全部已安装技能',
    params: { properties: { name: { type: 'string', description: '技能 id（如 humanizer-zh），留空则列出全部技能' } } },
    run: ({ name } = {}) => {
      const key = String(name || '').trim();
      if (!key) return listSkills().map(s => `- ${s.id}：${s.description}`).join('\n') || '没有安装任何技能';
      const s = getSkill(key);
      if (!s) return `没有找到技能「${key}」。可用技能：` + (listSkills().map(x => x.id).join('、') || '无');
      return `【技能：${s.name}】\n${s.description}\n\n${String(s.content || '').slice(0, 30000)}`;
    },
  },
  color_palette: {
    label: '生成配色',
    desc: '根据主题色生成协调的 5 色色板（HEX）',
    params: { properties: { base: { type: 'string', description: '基础 HEX 颜色，如 #3b82f6' } }, required: ['base'] },
    run: ({ base }) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(base || '').trim());
      if (!m) throw new Error('请输入 #RRGGBB 格式颜色');
      const n = parseInt(m[1], 16);
      const ch = n.toString(16).padStart(6, '0');
      const rgb = [0, 2, 4].map(i => parseInt(ch.slice(i, i + 2), 16));
      const mix = (c, t, w) => '#' + c.map(v => Math.round(v * (1 - w) + t * w).toString(16).padStart(2, '0')).join('');
      return [mix(rgb, 255, 0.85), mix(rgb, 255, 0.5), '#' + ch, mix(rgb, 0, 0.25), mix(rgb, 0, 0.5)].join('  ');
    },
  },
};

export function toOpenAITools(names) {
  return names.filter(n => TOOLS[n]).map(n => ({
    type: 'function',
    function: { name: n, description: TOOLS[n].desc, parameters: { type: 'object', ...TOOLS[n].params } },
  }));
}

/** 直接把 MCP tools/list 的工具定义转换为 OpenAI 函数工具（描述和 schema 原样带过去） */
export function mcpToolsToOpenAI(serverKey, defs) {
  return defs.map(t => ({
    type: 'function',
    function: { name: `mcp__${serverKey}__${t.name}`, description: t.description || '', parameters: t.inputSchema || { type: 'object', properties: {} } },
  }));
}

export function mcpToolsToAnthropic(serverKey, defs) {
  return defs.map(t => ({ name: `mcp__${serverKey}__${t.name}`, description: t.description || '', input_schema: t.inputSchema || { type: 'object', properties: {} } }));
}

export function toAnthropicTools(names) {
  return names.filter(n => TOOLS[n]).map(n => ({
    name: n, description: TOOLS[n].desc, input_schema: { type: 'object', ...TOOLS[n].params },
  }));
}
