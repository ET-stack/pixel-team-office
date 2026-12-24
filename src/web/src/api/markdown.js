import MarkdownIt from 'markdown-it';
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

/** 把 [[SEND:id|text]] 标记渲染成小徽章再转 markdown */
export function renderMarkdown(src) {
  const text = String(src || '').replace(/\[\[SEND:([^|\]]+)\|([\s\S]*?)\]\]/g, (_, to, t) => `\n\n> 🔁 协同 → **@${to}**：${t.slice(0, 200)}\n\n`);
  return md.render(text);
}
export { md };
