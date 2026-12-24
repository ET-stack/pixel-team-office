// 最终输出处理器：只对「面向用户的自然语言文档」用 humanizer-zh 技能做一次必要的去 AI 味审校。
// 角色之间的协同消息（[[SEND:...]]）不经过这里，避免把技术术语、报错、代码变量、测试证据改坏。
import { chat } from './llm.js';
import { getSkill } from './store.js';

export const HUMANIZE_SKILL = 'humanizer-zh';
export const HUMANIZE_MODEL = process.env.TEAM_HUMANIZE_MODEL || 'intern/deepseek-v4.1-flash-1017';
// 审校超时（毫秒）：超时直接放弃，保留原文，不能拖慢或卡住对话
export const FINALIZE_TIMEOUT_MS = Number(process.env.TEAM_FINALIZE_TIMEOUT_MS || 45000);

const EXTRA_GUARD = `

---

【本次任务：最终输出审校（额外约束，优先执行）】

你是像素团队办公室的「最终输出处理器」，只做一件事：把用户将看到的中文自然语言正文做必要的去 AI 味审校。

- 只处理面向用户的自然语言正文。代码块、行内代码、命令、路径、URL、变量名 / 函数名 / 类名、报错与堆栈、日志、测试证据、数字、日期、版本号、ID 必须逐字保留，不得改写、缩写或"顺句子"。
- 不新增原文没有的事实、数字、结论或建议；不删原文的独立信息与限定（可能、据称、超过、仅、计划中）。
- 保留原有的标题层级、列表项顺序与 Markdown 结构；只改表达问题，通顺的句子可以原样保留。
- 只输出审校后的正文，不要解释改了哪里，不要加前言、结语或清单。`;

/** 是否值得做审校：太短的口语回复跳过；代码/日志占主体的文本跳过 */
export function shouldFinalize(text) {
  const t = String(text || '').trim();
  if (t.length < 80) return false;
  const fenced = (t.match(/```[\s\S]*?```/g) || []).join('').length;
  if (fenced / t.length > 0.5) return false;
  return true;
}

/** 用 humanizer-zh 技能审校一段面向用户的文本；失败由调用方决定是否回退原文 */
export async function humanizeFinal(text, opts = {}) {
  const skill = getSkill(HUMANIZE_SKILL);
  if (!skill) throw new Error(`最终输出处理器：未安装 ${HUMANIZE_SKILL} 技能`);
  const system = `你是像素团队办公室的「最终输出处理器」，负责对面向用户的自然语言文档做必要的去 AI 味审校。\n\n${String(skill.content || '').slice(0, 30000)}${EXTRA_GUARD}`;
  const input = String(text || '');
  const maxTokens = Math.min(8192, Math.max(1024, Math.ceil(input.length * 1.6) + 512));
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), opts.timeoutMs || FINALIZE_TIMEOUT_MS) : null;
  try {
    const r = await chat({
      model: opts.model || HUMANIZE_MODEL, system,
      messages: [{ role: 'user', content: input }],
      temperature: 0.3, maxTokens, signal: opts.signal || ctrl?.signal,
    });
    return { text: String(r.text || '').trim(), model: r.model || '', fallback: !!r.fallback };
  } finally {
    if (timer) clearTimeout(timer);
  }
}