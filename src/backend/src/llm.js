// Node 14 没有内置 fetch：用 http 模块实现一个最小兼容层（流式 body 通过 res.body.getReader 读取）
import http from 'node:http';
import https from 'node:https';

const HAS_FETCH = typeof globalThis.fetch === 'function';
function httpFetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, headers }, res => {
      const headersObj = { get: k => res.headers[k.toLowerCase()] ?? null };
      // 直接监听 res 的 data，首块数据到来后再 resolve（避免消费前丢数据）
      const stream = res.headers['content-type']?.includes('event-stream');
      const pending = [];
      let waiter = null, ended = false;
      const flush = () => {
        if (waiter && pending.length) { const v = pending.shift(); const w = waiter; waiter = null; w.ok({ done: false, value: v }); }
        else if (waiter && ended) { const w = waiter; waiter = null; w.ok({ done: true }); }
      };
      if (stream) {
        res.on('data', v => { pending.push(new Uint8Array(v)); flush(); });
        res.on('end', () => { ended = true; flush(); });
        res.on('error', () => { ended = true; flush(); });
      }
      const reader = {
        read() {
          return new Promise(ok => { waiter = { ok }; flush(); });
        },
        cancel() { res.destroy(); },
      };
      resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        headers: headersObj,
        body: stream ? { getReader: () => reader } : null,
        text: () => new Promise(ok => { let s = ''; res.on('data', v => (s += v)); res.on('end', () => ok(s)); }),
        json: () => new Promise((ok, bad) => { let s = ''; res.on('data', v => (s += v)); res.on('end', () => { try { ok(JSON.parse(s)); } catch (e) { bad(e); } }); }),
      });
    });
    if (signal) {
      if (signal.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      signal.addEventListener('abort', () => req.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
// 只有真正的 AbortSignal 才能交给全局 fetch（Node 22 的 undici 在 GC 清理时会调用 signal.removeEventListener，
// 传入 server.js 里精简的 AbortCtl.signal 会直接让进程崩掉）；精简 signal 走 httpFetch 兼容层
const isNativeSignal = s => !!s && typeof s.addEventListener === 'function' && typeof s.removeEventListener === 'function';
const doFetch = (url, opts = {}) => (HAS_FETCH && (!opts.signal || isNativeSignal(opts.signal)) ? globalThis.fetch(url, opts) : httpFetch(url, opts));

// ============================================================================
// 模型网关调用
// 统一接本机 Claude Code 免费模型网关（默认 http://127.0.0.1:7865）：
//   · 优先用 Claude Code 配置里的免费模型：书生·发现 intern/*、云知声 U2 unisound/*、七牛云 qiniu/*
//   · 这些模型统一走 Anthropic /v1/messages（网关内部对云知声做 OpenAI 双向翻译）
//   · 本地的其它网关模型（如 deepseek-v4.1-flash，由 7865 透传给 7864 老网关）只作兜底：
//     当角色指定的免费模型限流 / 报错 / 空响应时，chat() 自动按「免费模型链 → 本地兜底」逐个重试
// 统一输出事件：{type:'delta',text} / {type:'tool_call',id,name,args} / {type:'done'}
// ============================================================================
// 读取 Claude Code 配置（~/.claude/settings.json）：网关地址、密钥与模型清单都从这里兜底
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG, MODELS } from './config.js';

function readClaudeSettings() {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')); } catch { return {}; }
}
const CLAUDE_ENV = readClaudeSettings().env || {};

export const GATEWAY_URL = String(process.env.TEAM_GATEWAY_URL || process.env.ANTHROPIC_BASE_URL || CLAUDE_ENV.ANTHROPIC_BASE_URL || CONFIG.gateway?.url || 'http://127.0.0.1:7865').replace(/\/+$/, '');
export const GATEWAY_KEY = process.env.TEAM_GATEWAY_KEY || process.env.ANTHROPIC_AUTH_TOKEN || CLAUDE_ENV.ANTHROPIC_AUTH_TOKEN || '';

// ---------- 模型分层 ----------
/** Claude Code 免费网关模型前缀：书生·发现 / 云知声 / 七牛云 */
export const FREE_MODEL_PREFIXES = ['intern/', 'unisound/', 'qiniu/'];
export const isFreeModel = m => FREE_MODEL_PREFIXES.some(p => String(m || '').startsWith(p));
/** 本地兜底模型（走老网关，只在免费模型都不可用时才补位；可用 TEAM_LOCAL_MODELS 或 config/models.json 覆盖） */
export const LOCAL_FALLBACK_MODELS = String(process.env.TEAM_LOCAL_MODELS || (MODELS.localFallback || ['deepseek-v4.1-flash']).join(','))
  .split(',').map(s => s.trim()).filter(Boolean);
/** 免费模型之间的兜底顺序：读 config/models.json 的 freeChain，可用 TEAM_FALLBACK_MODELS 覆盖 */
const DEFAULT_FREE_CHAIN = (Array.isArray(MODELS.freeChain) && MODELS.freeChain.length)
  ? MODELS.freeChain
  : ['intern/deepseek-v4.1-flash-1017', 'intern/qwen3.8-27b', 'qiniu/deepseek-v4.1-flash', 'unisound/u2-flash', 'intern/Sage-A1.5'];
const DEFAULT_MODEL = MODELS.defaultModel || DEFAULT_FREE_CHAIN[0];

// 读取 Claude Code 配置（~/.claude/settings.json）里的模型（见文件开头 readClaudeSettings）

/** Claude Code 配置里的免费网关模型清单（去重，保持顺序）：主模型 → 各槽位环境变量 → availableModels → fallbackModel；非免费（本地/付费）模型不列入 */
export function claudeCodeModels() {
  const s = readClaudeSettings(); const env = s.env || {};
  const alias = { sonnet: env.ANTHROPIC_DEFAULT_SONNET_MODEL, opus: env.ANTHROPIC_DEFAULT_OPUS_MODEL, haiku: env.ANTHROPIC_DEFAULT_HAIKU_MODEL, default: env.ANTHROPIC_MODEL };
  const resolve = m => alias[m] || m;
  const list = [];
  const push = m => { if (m && typeof m === 'string' && isFreeModel(m) && !list.includes(m)) list.push(m); };
  if (typeof s.model === 'string') push(resolve(s.model));
  for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_CUSTOM_MODEL_OPTION']) push(env[k]);
  for (const k of ['availableModels', 'fallbackModel']) {
    const v = s[k]; if (Array.isArray(v)) v.forEach(m => push(resolve(m)));
  }
  return list;
}

/** 模型清单：free = 书生/云知声/七牛等 Claude Code 免费模型；local = 本地兜底模型（排最后） */
export async function listModels() {
  const cc = claudeCodeModels();
  const free = [];
  const pushFree = m => { if (isFreeModel(m) && !free.includes(m)) free.push(m); };
  cc.forEach(pushFree);
  try {
    const r = await doFetch(GATEWAY_URL + '/v1/models', { headers: { Authorization: 'Bearer ' + GATEWAY_KEY } });
    const j = await r.json();
    (j.data || []).map(m => m.id).forEach(pushFree);
  } catch {}
  const local = LOCAL_FALLBACK_MODELS.filter(m => !free.includes(m));
  return { free, local, all: [...free, ...local] };
}

/** 角色未指定模型时的默认模型：优先生成 config/models.json 的 defaultModel，其次 Claude Code 配置的第一个免费模型 */
export function defaultModel() {
  const cc = claudeCodeModels();
  if (cc.includes(DEFAULT_MODEL)) return DEFAULT_MODEL;
  return cc[0] || DEFAULT_MODEL;
}

/** 某模型失败时的回退顺序：指定模型 → 免费模型链（书生/七牛/云知声）→ 本地兜底（永远排最后） */
export function fallbackModels(model) {
  const envChain = (process.env.TEAM_FALLBACK_MODELS || '').split(',').map(s => s.trim()).filter(Boolean);
  const freeChain = envChain.length ? envChain : DEFAULT_FREE_CHAIN;
  const chain = [];
  const push = m => { if (m && !chain.includes(m)) chain.push(m); };
  push(model || defaultModel());
  freeChain.forEach(push);
  LOCAL_FALLBACK_MODELS.forEach(push); // 本地模型放最后：其它都不可用才补位
  return chain;
}

async function readSSE(res, onEvent) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { onEvent(JSON.parse(data)); } catch {}
    }
  }
}

function collectFromPiece(piece, state) {
  if (!piece) return;
  if (typeof piece === 'string') { state.text += piece; return; }
  if (piece.type === 'text' && piece.text) state.text += piece.text;
  else if (piece.type === 'thinking' && piece.thinking) state.thinking += piece.thinking;
  else if (piece.type === 'tool_use') state.tools.push({ id: piece.id, name: piece.name, input: piece.input || {} });
}

/** 工具定义归一化：上游无论给 OpenAI 格式（{type:'function',function:{...}}）还是 Anthropic 格式（{name,input_schema}），都转成当前协议要求的格式 */
function toOpenAITools(tools = []) {
  return tools.map(t => (t && t.type === 'function' && t.function
    ? t
    : { type: 'function', function: { name: t.name, description: t.description || '', parameters: t.input_schema || { type: 'object', properties: {} } } }));
}
function toAnthropicTools(tools = []) {
  return tools.map(t => (t && t.input_schema
    ? { name: t.name, description: t.description || '', input_schema: t.input_schema }
    : { name: t.function?.name || t.name, description: t.function?.description || t.description || '', input_schema: t.function?.parameters || { type: 'object', properties: {} } }));
}

/**
 * 调用模型，返回 {text, thinking, toolCalls, protocol, model, requestedModel, fallback}
 * 指定模型限流 / 报错 / 返回空内容时，自动按 fallbackModels() 顺序换下一个模型，直到有结果或全部失败。
 */
export async function chat({ model, system, messages, tools = [], temperature = MODELS.params?.temperature ?? 0.7, maxTokens = MODELS.params?.maxTokens ?? 2048, signal, protocol }) {
  const requested = model || defaultModel();
  const candidates = fallbackModels(requested);
  const errors = [];
  // 本机 7865 网关只暴露 Anthropic /v1/messages，默认先走 anthropic；显式指定协议时把它排第一、另一个仍作兜底
  const order = protocol === 'openai' ? ['openai', 'anthropic'] : ['anthropic', 'openai'];
  for (const m of candidates) {
    for (const p of order) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      try {
        const r = p === 'openai'
          ? await callOpenAI({ model: m, system, messages, tools: toOpenAITools(tools), temperature, maxTokens, signal })
          : await callAnthropic({ model: m, system, messages, tools: toAnthropicTools(tools), temperature, maxTokens, signal });
        // 有些网关不会报错，而是返回空内容（例如不支持 tools / 协议不匹配）——当作失败，换协议或下一个模型
        if (r.text || r.toolCalls.length) return { ...r, model: m, requestedModel: requested, fallback: m !== requested };
        errors.push(`${m} ${p}协议: 返回空内容`);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        errors.push(`${m} ${p === 'openai' ? 'OpenAI' : 'Anthropic'}协议: ${String(e.message || '').split('\n')[0]}`);
      }
    }
  }
  throw new Error(`模型调用失败（${GATEWAY_URL}，已依次尝试：${candidates.join(' → ')}）\n` + errors.join('\n'));
}

// 内部统一消息格式：
//   {role:'user', content:'...'} | {role:'assistant', text, toolCalls:[{id,name,args}]} | {role:'tool', toolCallId, name, content}

async function callOpenAI({ model, system, messages, tools, temperature, maxTokens, signal }) {
  const msgs = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') msgs.push({ role: 'user', content: m.content });
    else if (m.role === 'assistant') {
      const o = { role: 'assistant', content: m.text || '' };
      if (m.toolCalls?.length) o.tool_calls = m.toolCalls.map(t => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args || {}) } }));
      msgs.push(o);
    } else if (m.role === 'tool') msgs.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
  }
  const body = { model, messages: msgs, temperature, max_tokens: maxTokens, stream: true };
  if (tools.length) body.tools = tools;
  const res = await doFetch(GATEWAY_URL + '/v1/chat/completions', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + GATEWAY_KEY },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const ct = res.headers.get('content-type') || '';
  const state = { text: '', thinking: '', tools: [] };
  if (!ct.includes('event-stream')) {
    const j = await res.json();
    const c = j.choices?.[0]?.message;
    if (!c) throw new Error('响应格式异常');
    state.text = c.content || '';
    for (const t of c.tool_calls || []) {
      let args = {}; try { args = JSON.parse(t.function.arguments || '{}'); } catch {}
      state.tools.push({ id: t.id, name: t.function.name, input: args });
    }
  } else {
    const calls = new Map();
    await readSSE(res, ev => {
      for (const ch of ev.choices || []) {
        const d = ch.delta || {};
        if (d.content) state.text += d.content;
        if (d.reasoning_content) state.thinking += d.reasoning_content;
        for (const tc of d.tool_calls || []) {
          const i = tc.index ?? 0;
          if (!calls.has(i)) calls.set(i, { id: tc.id || 'call_' + i, name: '', arguments: '' });
          const c = calls.get(i);
          if (tc.id) c.id = tc.id;
          if (tc.function?.name) c.name += tc.function.name;
          if (tc.function?.arguments) c.arguments += tc.function.arguments;
        }
      }
    });
    for (const [, c] of calls) {
      let args = {}; try { args = JSON.parse(c.arguments || '{}'); } catch {}
      state.tools.push({ id: c.id, name: c.name, input: args });
    }
  }
  return {
    protocol: 'openai', text: state.text, thinking: state.thinking,
    toolCalls: state.tools.map(t => ({ id: t.id, name: t.name, args: t.input })),
  };
}

async function callAnthropic({ model, system, messages, tools, temperature, maxTokens, signal }) {
  const msgs = [];
  for (const m of messages) {
    if (m.role === 'user') msgs.push({ role: 'user', content: m.content });
    else if (m.role === 'assistant') {
      const blocks = [];
      if (m.text) blocks.push({ type: 'text', text: m.text });
      for (const t of m.toolCalls || []) blocks.push({ type: 'tool_use', id: t.id, name: t.name, input: t.args || {} });
      if (blocks.length) msgs.push({ role: 'assistant', content: blocks });
    } else if (m.role === 'tool') {
      const last = msgs[msgs.length - 1];
      const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: String(m.content ?? '') };
      if (last?.role === 'user' && Array.isArray(last.content)) last.content.push(block);
      else msgs.push({ role: 'user', content: [block] });
    }
  }
  const body = { model, system, messages: msgs, temperature, max_tokens: maxTokens, stream: true };
  if (tools.length) body.tools = tools;
  const res = await doFetch(GATEWAY_URL + '/v1/messages', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'x-api-key': GATEWAY_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const state = { text: '', thinking: '', tools: [] };
  const cur = new Map();
  await readSSE(res, ev => {
    if (ev.type === 'content_block_start') {
      const b = ev.content_block;
      if (b?.type === 'tool_use') cur.set(ev.index, { id: b.id, name: b.name, json: '' });
      else if (b?.type === 'text' && b.text) state.text += b.text;
    } else if (ev.type === 'content_block_delta') {
      const d = ev.delta || {};
      if (d.type === 'text_delta') state.text += d.text;
      else if (d.type === 'thinking_delta') state.thinking += d.thinking;
      else if (d.type === 'input_json_delta' && cur.has(ev.index)) cur.get(ev.index).json += d.partial_json;
    } else if (ev.type === 'content_block_stop' && cur.has(ev.index)) {
      const c = cur.get(ev.index); let args = {}; try { args = JSON.parse(c.json || '{}'); } catch {}
      state.tools.push({ id: c.id, name: c.name, input: args });
      cur.delete(ev.index);
    }
  });
  return {
    protocol: 'anthropic', text: state.text, thinking: state.thinking,
    toolCalls: state.tools.map(t => ({ id: t.id, name: t.name, args: t.input })),
  };
}

/** 简单的非流式封装 */
export async function complete({ model, system, prompt, maxTokens = 1024, temperature = 0.5 }) {
  const r = await chat({ model, system, messages: [{ role: 'user', content: prompt }], maxTokens, temperature });
  return r.text;
}