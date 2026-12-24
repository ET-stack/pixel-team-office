// 单个 Agent 的执行：组装系统提示词 + 工具（内置工具 + MCP）+ 多轮工具调用循环
import { chat } from './llm.js';
import { TOOLS, toOpenAITools, toAnthropicTools, mcpToolsToOpenAI, mcpToolsToAnthropic } from './tools.js';
import * as mcp from './mcp.js';
import { buildSystemPrompt } from './store.js';

const MAX_ROUNDS = 10;

export function makeEmitter(send) {
  return ev => { try { send(ev); } catch {} };
}

/** 解析 @名字，把消息转给对应 Agent */
export function parseMentions(text, agents) {
  const found = [];
  for (const a of agents) {
    const names = [a.name, a.id, ...(Array.isArray(a.aliases) ? a.aliases : [])].filter(Boolean);
    if (names.some(n => new RegExp(`@${escapeRe(n)}(?![\\w])`).test(text))) found.push(a);
  }
  return [...new Map(found.map(a => [a.id, a])).values()];
}
const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 解析协同标记 [[SEND:目标id|消息内容]] */
export function extractSendMarkers(text) {
  const re = /\[\[SEND:([^|\]]+)\|([\s\S]*?)\]\]/g;
  const msgs = []; let m;
  while ((m = re.exec(text))) msgs.push({ to: m[1].trim(), text: m[2].trim() });
  return msgs;
}

function resolveToolSet(agent, mcpCfg) {
  const openai = []; const anthropic = []; const routes = {};
  for (const n of agent.tools || []) {
    if (!TOOLS[n]) continue;
    openai.push(...toOpenAITools([n]));
    anthropic.push(...toAnthropicTools([n]));
    routes[n] = { kind: 'builtin', name: n };
  }
  for (const key of agent.mcpServers || []) {
    const s = mcpCfg.servers?.[key];
    if (!s || !s.enabled) continue;
    if (s.builtin) {
      for (const n of s.tools || []) {
        if (!TOOLS[n]) continue;
        openai.push(...toOpenAITools([n]));
        anthropic.push(...toAnthropicTools([n]));
        routes[n] = { kind: 'builtin', name: n };
      }
    } else {
      const pref = `mcp__${key}__`;
      // 优先用 MCP tools/list 返回的完整定义（描述 + inputSchema）；没有时用名称列表兜底
      const defs = s.toolDefs?.length
        ? s.toolDefs.map(t => ({ name: t.name, description: `[MCP:${s.name}] ${t.description || ''}`, inputSchema: t.inputSchema || { type: 'object', properties: {} } }))
        : (s.tools || []).map(n => ({ name: n, description: `[MCP:${s.name}] 外部 MCP 工具 ${n}`, inputSchema: { type: 'object', properties: {} } }));
      if (defs.length) {
        openai.push(...mcpToolsToOpenAI(key, defs));
        anthropic.push(...mcpToolsToAnthropic(key, defs));
      }
      const names = s.toolDefs?.length ? s.toolDefs.map(t => t.name) : (s.tools || []);
      for (const n of names) routes[pref + n] = { kind: 'mcp', key, name: n };
    }
  }
  return { openai, anthropic, routes };
}

/** 为外部 MCP 服务器加载最新工具列表（失败不影响主流程） */
export async function refreshMcpTools(agent, mcpCfg) {
  for (const key of agent.mcpServers || []) {
    const s = mcpCfg.servers?.[key];
    if (!s || s.builtin || !s.enabled || !s.command) continue;
    try { const defs = await mcp.listTools(key, s); s.tools = defs.map(t => t.name); s.toolDefs = defs.map(t => ({ name: t.name, description: t.description || '', inputSchema: t.inputSchema || null })); } catch { s.tools = []; s.toolDefs = []; }
  }
}

export function agentHasTools(agent, mcpCfg) {
  const t = resolveToolSet(agent, mcpCfg);
  return t.openai.length > 0;
}

export function resolveTools(agent, mcpCfg) { return resolveToolSet(agent, mcpCfg); }

/** 执行单个工具调用 */
export async function execTool(name, args, ctx, mcpCfg) {
  const { routes } = resolveToolSet(ctx.agent, mcpCfg);
  const r = routes[name];
  if (!r) return `当前角色没有可用的工具「${name}」`;
  try {
    if (r.kind === 'builtin') return String(await TOOLS[r.name].run(args || {}, ctx));
    return await mcp.callTool(r.key, mcpCfg.servers[r.key], r.name, args);
  } catch (e) { return '[工具错误] ' + e.message; }
}

/**
 * 运行一个 Agent 并流式输出
 * @param agent 角色配置
 * @param history 该角色自身的对话历史（内部格式）
 * @param userContent 本轮用户/协同消息文本
 */
export async function runAgent({ agent, history, userContent, kb = '', notes = [], mcpCfg, send, signal, opts = {} }) {
  const emit = makeEmitter(send);
  await refreshMcpTools(agent, mcpCfg); // 首次需要时拉取外部 MCP 工具
  const toolSet = resolveToolSet(agent, mcpCfg);
  let system = buildSystemPrompt(agent, kb);
  const ctx = { agent, kb: kb ? [kb] : [], notes, collabHint: opts.collabHint || '' };
  const messages = [...history, { role: 'user', content: userContent }];
  const log = []; // 本轮新增消息：{role:'user'|'assistant'|'tool', ...}
  log.push(messages[messages.length - 1]);
  let fullText = '';
  let protocol = '';
  let usedModel = '';

  // 工具 schema 在协议确定前默认用 OpenAI 格式；chat() 在首轮成功后返回实际协议，随后按协议切换
  const toolsOf = proto => (proto === 'anthropic' ? toolSet.anthropic : toolSet.openai);
  let tools = toolsOf('openai');
  if (toolSet.openai.length) {
    system = system + '\n\n【工具使用】你可以调用提供的工具来完成任务（计算、读写沙盒文件、检索知识库、记录笔记等）。需要精确结果时先用工具，再基于结果回答，不要编造工具输出。';
  }
  const collab = ctx.collabHint || '';
  if (collab) system = system + '\n\n【团队协作】' + collab;

  emit({ type: 'status', state: 'thinking' });
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const hasTools = tools.length > 0;
    let r;
    try {
      r = await chat({
        model: agent.model, system, messages,
        tools, protocol,
        temperature: agent.temperature ?? 0.7, maxTokens: agent.maxTokens ?? 2048, signal,
      });
    } catch (e) {
      // 某些网关对 tools 支持不佳时降级：去掉工具再试一次
      if (hasTools && round === 0) {
        r = await chat({ model: agent.model, system, messages, tools: [], protocol, temperature: agent.temperature ?? 0.7, maxTokens: agent.maxTokens ?? 2048, signal });
      } else throw e;
    }
    if (r.model) usedModel = r.model; // 实际回答的模型（可能因限流/失败自动回退过）
    if (r.protocol && r.protocol !== protocol) { protocol = r.protocol; tools = toolsOf(protocol); }
    if (r.text) { fullText += r.text; emit({ type: 'delta', text: r.text }); }
    const asst = { role: 'assistant', text: r.text, toolCalls: r.toolCalls };
    messages.push(asst); log.push(asst);
    if (!r.toolCalls.length) break;
    if (round === MAX_ROUNDS - 1) break;
    for (const tc of r.toolCalls) {
      emit({ type: 'tool_start', id: tc.id, name: tc.name, args: tc.args });
      const out = await execTool(tc.name, tc.args, ctx, mcpCfg);
      emit({ type: 'tool_end', id: tc.id, name: tc.name, output: out });
      const tm = { role: 'tool', toolCallId: tc.id, name: tc.name, content: out };
      messages.push(tm); log.push(tm);
    }
  }
  emit({ type: 'done', protocol, model: usedModel });
  return { messages: log, text: fullText, notes: ctx.notes, model: usedModel };
}
