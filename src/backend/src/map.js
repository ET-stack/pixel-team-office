// 地图互动：玩家操作角色在地图上走动，碰到其他角色时按「性格 + 当前状态（饱腹/心情/好感/重复碰撞）」给出反馈
// 反馈台词库在 data/profiles/map/voices.json（每个角色一份，私有占位示例见 data/profiles.example/map/）；
// 触碰记录在 data/profiles/map/state.json（运行时生成，整个 profiles 目录不入库）
import fs from 'node:fs';
import path from 'node:path';
import { PROFILES_DIR, getAgent, appendCognitionJournal } from './store.js';
import { getAgentState, applyInteraction } from './feeding.js';

const MAP_DIR = path.join(PROFILES_DIR, 'map');
const VOICES_FILE = path.join(MAP_DIR, 'voices.json');
const TOUCH_FILE = path.join(MAP_DIR, 'state.json');

// 反馈类别 → 中文标签（前端气泡 / 互动记录展示用）
export const CATEGORY_LABELS = {
  first: '初次碰面',
  normal: '日常打闹',
  close: '亲密贴贴',
  repeat: '反复撞人',
  hungry: '饿着肚子',
  full: '吃撑了',
  moodNeg: '情绪低落',
};

// 没有专属台词库的角色：用角色口头禅拼通用反馈
const GENERIC_VOICES = {
  first: ['「{catch}」', '干嘛？有事说事。'],
  normal: ['「{catch}」', '别闹，我正忙着呢。'],
  close: ['「{catch}」', '行吧，让你碰一下。'],
  repeat: ['别撞了别撞了。', '再撞我要生气了。'],
  hungry: ['撞我也没用，我饿着呢。'],
  full: ['刚吃撑，别晃我。'],
  moodNeg: ['今天心情一般，让我静一静。'],
};

const REPEAT_WINDOW_MS = 60000;   // 60 秒内被碰 >= 3 次算「反复撞人」
const REPEAT_THRESHOLD = 3;
const AFFECTION_COOLDOWN_MS = 5 * 60000; // 好感 +1 的冷却：同一角色 5 分钟内只加一次
const JOURNAL_COOLDOWN_MS = 5 * 60000;   // 写认知日志的冷却，避免刷屏

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function saveTouches(data) {
  fs.mkdirSync(MAP_DIR, { recursive: true });
  fs.writeFileSync(TOUCH_FILE, JSON.stringify(data, null, 2), 'utf8');
}

/** 从台词库里挑一句，尽量不和上一次重复 */
function pickLine(bank, lastLine, vars) {
  const list = (Array.isArray(bank) ? bank : []).map(t => String(t).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? ''));
  if (!list.length) return '';
  let pool = list.length > 1 ? list.filter(l => l !== lastLine) : list;
  if (!pool.length) pool = list;
  return pool[Math.floor(Math.random() * pool.length)];
}

/** 一次「触碰」：返回这个角色此时此刻的性格化反馈，并把好感/心情变化写回投喂状态 */
export function touch({ agentId, fromId = 'player', fromName = '你' } = {}) {
  if (!agentId) throw Object.assign(new Error('缺少 agentId'), { status: 400 });
  const agent = getAgent(agentId);
  const from = String(fromName || '你').slice(0, 20);
  const voicesCfg = loadJson(VOICES_FILE, {});
  const cfg = voicesCfg[agentId] || null;
  const personality = cfg?.personality || agent.persona || agent.role || '';
  const runtime = getAgentState(agentId); // 没有投喂档案时为 null（通用反馈）
  const state = runtime?.state || null;
  const perception = runtime?.perception || null;
  const mood = perception?.mood || null;

  const now = Date.now();
  const touches = loadJson(TOUCH_FILE, {});
  const rec = touches[agentId] || { count: 0, recent: [], lastAt: 0 };
  const recent = (Array.isArray(rec.recent) ? rec.recent : []).filter(t => now - t < REPEAT_WINDOW_MS);
  recent.push(now);
  rec.count = (rec.count || 0) + 1;
  rec.recent = recent.slice(-20);
  rec.lastAt = now;

  // 1) 先看是否被反复撞，再看饱/饿、情绪、亲密度、是否初次
  let category = 'normal';
  if (recent.length >= REPEAT_THRESHOLD) category = 'repeat';
  else if (state && state.satiety >= 88) category = 'full';
  else if (state && state.satiety < 25) category = 'hungry';
  else if (mood?.negative) category = 'moodNeg';
  else if (state && state.affection >= 72) category = 'close';
  else if (rec.count === 1) category = 'first';

  // 2) 好感/心情变化：反复撞会掉一点心情，其他正向互动每 5 分钟最多 +1 好感
  let affectionDelta = 0, moodDelta = 0;
  if (category === 'repeat') {
    moodDelta = -1;
  } else if (category === 'first' || category === 'normal' || category === 'close') {
    if (!rec.lastAffectionAt || now - rec.lastAffectionAt > AFFECTION_COOLDOWN_MS) {
      affectionDelta = 1; moodDelta = 1; rec.lastAffectionAt = now;
    }
  }

  // 3) 选台词：优先专属台词库，没有就用口头禅拼通用反馈
  const bank = cfg?.voices?.[category] || GENERIC_VOICES[category] || GENERIC_VOICES.normal;
  const line = pickLine(bank, rec.lastLine, { catch: agent.catchphrase || '', name: agent.name });
  const lines = line ? [line] : [`「${agent.catchphrase || '……'}」`];
  rec.lastLine = line;

  // 4) 触发原因（给前端展示「为什么是这句反馈」）
  const bits = [`性格：${personality}`];
  if (category === 'repeat') bits.push(`感知：${REPEAT_WINDOW_MS / 1000} 秒内被${from}碰了 ${recent.length} 次，耐心耗尽`);
  else if (category === 'full') bits.push(`感知：饱腹度 ${state.satiety}/100，吃撑了`);
  else if (category === 'hungry') bits.push(`感知：饱腹度 ${state.satiety}/100，正饿着`);
  else if (category === 'moodNeg') bits.push(`感知：当前情绪「${mood.label}」${mood.source ? '（' + mood.source + '）' : ''}`);
  else if (category === 'close') bits.push(`好感度 ${state.affection}/100（${state.affectionTier}），已经很熟了`);
  else if (category === 'first') bits.push(`这是${from}第一次在地图上碰到我`);

  // 5) 写回投喂状态（没档案的角色只返回台词，不改状态）
  let finalState = state, finalPerception = perception;
  if (runtime) {
    const updated = applyInteraction(agentId, { affection: affectionDelta, mood: moodDelta });
    if (updated) { finalState = updated.state; finalPerception = updated.perception; }
  }

  // 6) 写认知日志（限频）：下次聊天时角色会记得被碰过
  if (!rec.lastJournalAt || now - rec.lastJournalAt > JOURNAL_COOLDOWN_MS) {
    try {
      appendCognitionJournal(agentId, '触碰', `${from}走过来碰了碰我，我的反应：${line}`);
      rec.lastJournalAt = now;
    } catch {}
  }

  touches[agentId] = rec;
  saveTouches(touches);

  return {
    ok: true,
    agentId,
    agentName: agent.name,
    fromId,
    fromName: from,
    category,
    categoryLabel: CATEGORY_LABELS[category] || category,
    personality,
    lines,
    reactionText: lines.join('\n'),
    affectionDelta,
    moodDelta,
    reason: bits.join('；'),
    touchCount: rec.count,
    recentCount: recent.length,
    state: finalState,
    perception: finalPerception,
    at: now,
  };
}

/** 地图触碰记录（调试/管理用） */
export function getMapState(agentId = '') {
  const touches = loadJson(TOUCH_FILE, {});
  return agentId ? (touches[agentId] || null) : touches;
}