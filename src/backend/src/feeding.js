// 投喂系统：根据角色记忆、兴趣偏好、当前感知（情绪/饱腹/时间/重复投喂）计算反馈量并生成角色化反馈
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, PROFILES_DIR, getAgent, readCognitionJournal, appendCognitionJournal } from './store.js';

// 食物库是公开种子数据；角色投喂档案与当前状态含个人画像，存放在私有目录 data/profiles/feeding/
const FOODS_DIR = path.join(DATA_DIR, 'feeding');
const FEED_DIR = path.join(PROFILES_DIR, 'feeding');
const FOODS_FILE = path.join(FOODS_DIR, 'foods.json');
const PROFILES_FILE = path.join(FEED_DIR, 'profiles.json');
const STATE_FILE = path.join(FEED_DIR, 'state.json');

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function loadFoods() { return loadJson(FOODS_FILE, []); }
function loadProfiles() { return loadJson(PROFILES_FILE, {}); }
function loadStates() { return loadJson(STATE_FILE, {}); }
function saveStates(map) {
  fs.mkdirSync(FEED_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(map, null, 2), 'utf8');
}
function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }
function pad2(n) { return String(n).padStart(2, '0'); }
function fmtDate(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function fmtTime(d) { return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }

function defaultState() {
  return { satiety: 30, mood: 55, affection: 60, updatedAt: Date.now(), feeds: [], totals: { count: 0, byFood: {} } };
}
function normalizeState(st) {
  const d = defaultState();
  const s = { ...d, ...(st || {}) };
  s.totals = { ...d.totals, ...(s.totals || {}) };
  s.totals.byFood = { ...(s.totals.byFood || {}) };
  s.feeds = Array.isArray(s.feeds) ? s.feeds : [];
  return s;
}
/** 随时间衰减：饱腹度约 10/小时下降；心情缓慢回落到 50 */
function effectiveState(st, now) {
  const s = normalizeState(st);
  const hours = Math.max(0, Math.min(48, (now - (s.updatedAt || now)) / 3600000));
  const satiety = Math.max(0, Math.round((s.satiety ?? 30) - hours * 10));
  const moodDrift = s.mood > 50 ? -Math.min(s.mood - 50, hours * 1.5) : Math.min(50 - s.mood, hours * 1.5);
  const mood = Math.round(clamp((s.mood ?? 55) + moodDrift, 0, 100));
  return { ...s, satiety, mood };
}

const NEG_WORDS = ['烦死了', '很心烦', '心烦', '不想上班', '无语住了', '无语', '内耗', '焦虑', '心累', '撑不住', '崩溃', '压力', '难受', '失眠', '累'];
const POS_WORDS = ['开心', '好多了', '挺好', '高兴', '轻松', '顺利', '舒服', '不错'];

/** 感知当前情绪：优先看角色自己最近的认知日志（不含投喂记录），否则用档案里的最近聊天状态 */
function perceiveMood(agentId, profile) {
  // 投喂/地图触碰都是互动记录，不代表角色自己的情绪，排除掉
  const entries = readCognitionJournal(agentId, 12).filter(e => e.type !== '投喂' && e.type !== '触碰');
  if (entries.length) {
    const last3 = entries.slice(-3);
    const txt = last3.map(e => e.content || '').join(' ');
    let neg = 0, pos = 0;
    for (const k of NEG_WORDS) if (txt.includes(k)) neg++;
    for (const k of POS_WORDS) if (txt.includes(k)) pos++;
    if (neg || pos) {
      const negative = neg >= pos;
      return {
        negative,
        label: negative ? '有点烦/累' : '心情不错',
        source: `认知日志 ${last3[last3.length - 1].date || ''}`.trim(),
      };
    }
  }
  const rm = profile.recentMood || {};
  return {
    negative: !!rm.negative,
    label: rm.label || (rm.negative ? '有点烦/累' : '平稳'),
    source: rm.source || '角色档案',
    reason: rm.reason || '',
  };
}

function timeInfo(now) {
  const d = now instanceof Date ? now : new Date(now);
  const hour = d.getHours();
  const month = d.getMonth() + 1;
  const timeSlot = hour < 5 ? '凌晨' : hour < 10 ? '早上' : hour < 14 ? '中午' : hour < 17 ? '下午' : hour < 21 ? '晚上' : '深夜';
  return { hour, month, dateStr: fmtDate(d), timeSlot };
}

function matchWhen(when, ctx) {
  if (!when) return true;
  const { food, hour, month, dateStr, mood, satiety } = ctx;
  if (when.foodIds && !when.foodIds.includes(food.id)) return false;
  if (when.tagsAny && !food.tags.some(t => when.tagsAny.includes(t))) return false;
  if (when.categoryIn && !when.categoryIn.includes(food.category)) return false;
  if (when.minPrice != null && food.price < when.minPrice) return false;
  if (when.maxPrice != null && food.price > when.maxPrice) return false;
  if (when.moodNegative != null && when.moodNegative !== mood.negative) return false;
  if (when.satietyGte != null && satiety < when.satietyGte) return false;
  if (when.satietyLt != null && satiety >= when.satietyLt) return false;
  if (when.hours && !when.hours.includes(hour)) return false;
  if (when.monthsIn && !when.monthsIn.includes(month)) return false;
  if (when.datesIn && !when.datesIn.includes(dateStr)) return false;
  return true;
}

function levelOf(score) {
  if (score >= 88) return { key: 'love', label: '超喜欢' };
  if (score >= 68) return { key: 'like', label: '喜欢' };
  if (score >= 50) return { key: 'normal', label: '还行' };
  if (score >= 32) return { key: 'meh', label: '勉强' };
  return { key: 'dislike', label: '嫌弃' };
}

function affectionTier(v) {
  if (v >= 85) return '亲密';
  if (v >= 65) return '很熟';
  if (v >= 45) return '熟络';
  return '客气';
}

function fill(tpl, food) { return String(tpl || '').replace(/\{food\}/g, food.name); }

function pickLine(profile, key, food, seed = 0) {
  const bank = profile.voices?.[key];
  if (!Array.isArray(bank) || !bank.length) return '';
  const idx = Math.abs(Math.floor((Math.random() + seed) * bank.length)) % bank.length;
  return fill(bank[idx], food);
}

function publicState(st, now, moodPerception) {
  const eff = effectiveState(st, now);
  return {
    satiety: eff.satiety,
    mood: moodPerception ? eff.mood : eff.mood,
    moodLabel: moodPerception?.label || '',
    moodSource: moodPerception?.source || '',
    affection: Math.round(eff.affection ?? 60),
    affectionTier: affectionTier(Math.round(eff.affection ?? 60)),
    updatedAt: now,
    totals: eff.totals,
    feeds: eff.feeds.slice(0, 12),
  };
}

function buildPerception(agentId, profile, st, now) {
  const eff = effectiveState(st, now);
  const mood = perceiveMood(agentId, profile);
  const t = timeInfo(now);
  const lastFeed = eff.feeds[0] || null;
  return {
    ...t,
    mood,
    satiety: eff.satiety,
    affection: Math.round(eff.affection ?? 60),
    affectionTier: affectionTier(Math.round(eff.affection ?? 60)),
    lastFeed: lastFeed ? { foodId: lastFeed.foodId, foodName: lastFeed.foodName, emoji: lastFeed.emoji, at: lastFeed.at, date: lastFeed.date, time: lastFeed.time } : null,
  };
}

export function getOverview(agentId = '') {
  const foods = loadFoods();
  const profiles = loadProfiles();
  const states = loadStates();
  const now = Date.now();
  const ids = agentId ? [agentId] : Object.keys(profiles);
  const agents = ids.filter(id => profiles[id]).map(id => {
    const p = profiles[id];
    const st = normalizeState(states[id]);
    const perception = buildPerception(id, p, st, now);
    return {
      agentId: id,
      name: p.name,
      avatar: p.avatar,
      bio: p.bio,
      relationship: p.relationship,
      perception,
      state: publicState(st, now, perception.mood),
      voiceKeys: Object.keys(p.voices || {}),
    };
  });
  return { foods, agents, now };
}

export function feed({ agentId, foodId, from = '你' } = {}) {
  if (!agentId) throw new Error('缺少 agentId');
  const profiles = loadProfiles();
  const profile = profiles[agentId];
  if (!profile) throw new Error('该角色未配置投喂档案：' + agentId);
  if (!getAgent(agentId)) throw new Error('角色不存在：' + agentId);
  const foods = loadFoods();
  const food = foods.find(f => f.id === foodId);
  if (!food) throw new Error('没有这种食物：' + foodId);

  const now = Date.now();
  const d = new Date(now);
  const states = loadStates();
  const st = normalizeState(states[agentId]);
  const eff = effectiveState(st, now);
  const t = timeInfo(d);
  const mood = perceiveMood(agentId, profile);
  const ctx = { food, hour: t.hour, month: t.month, dateStr: t.dateStr, mood, satiety: eff.satiety };

  const base = 40;
  const deltas = [];

  // 1) 兴趣：对具体食物的偏好
  const foodLike = profile.likes?.[food.id] ?? 0;
  if (foodLike !== 0) {
    deltas.push({
      kind: '兴趣', label: foodLike > 0 ? `爱吃${food.name}` : `不太爱${food.name}`,
      delta: foodLike,
      reason: profile.foodReasons?.[food.id] || `兴趣：${food.name}${foodLike > 0 ? '很对胃口' : '不太对胃口'}`,
    });
  }

  // 2) 兴趣：口味标签加减
  const tagParts = [];
  let tagSum = 0;
  for (const tag of food.tags) {
    const v = profile.tagLikes?.[tag] ?? 0;
    if (v) { tagSum += v; tagParts.push(`${tag}${v > 0 ? '+' : ''}${v}`); }
  }
  if (tagSum !== 0) {
    deltas.push({ kind: '兴趣', label: '口味标签', delta: tagSum, reason: '口味偏好：' + tagParts.join('、') });
  }

  // 3) 记忆 / 感知 / 时间规则
  const specialRules = [];
  for (const rule of (profile.rules || [])) {
    if (!matchWhen(rule.when, ctx)) continue;
    deltas.push({ kind: rule.kind || '规则', label: rule.label, delta: rule.delta, reason: rule.reason });
    if (rule.voice) specialRules.push({ voice: rule.voice, delta: rule.delta, id: rule.id });
  }

  // 4) 重复投喂：边际递减
  const last = eff.feeds[0];
  if (last && last.foodId === food.id) {
    const hrs = (now - last.at) / 3600000;
    if (hrs < 4) {
      deltas.push({ kind: '感知', label: '连着喂同一样', delta: -10, reason: `过去 4 小时内已经喂过${food.name}，边际满足感下降` });
    } else if (hrs < 24) {
      deltas.push({ kind: '感知', label: '今天吃过了', delta: -4, reason: `24 小时内已经吃过${food.name}，没那么馋了` });
    }
  }

  // 5) 实在吃不下了
  let refused = false;
  if (eff.satiety >= 95) {
    refused = true;
    deltas.push({ kind: '感知', label: '实在吃不下了', delta: -22, reason: `当前饱腹度 ${eff.satiety}/100，已经到顶了` });
  }

  const sumDelta = deltas.reduce((a, b) => a + (b.delta || 0), 0);
  const score = clamp(Math.round(base + sumDelta), 0, 100);
  const fullTriggered = refused || deltas.some(d => d.label === '吃不下了' || d.label === '实在吃不下了');
  let lvl = levelOf(score);
  if (fullTriggered) lvl = { key: 'full', label: refused ? '吃不下了' : '吃撑了' };

  const satietyGain = refused ? 0 : Math.round(food.satiety * (eff.satiety >= 88 ? 0.35 : 1));
  const moodDelta = clamp(Math.round((score - 45) / 6), -8, 10);
  const affectionDelta = score >= 50 ? clamp(Math.round((score - 40) / 12), 1, 5) : (score < 30 ? -1 : 0);

  // 角色化反馈：先按档位出一条，再补最多 2 条命中的记忆/感知/时间规则台词
  // 嫌弃/吃撑/拒绝时，不再附加正向的安慰/节日/饥饿台词，避免前后矛盾
  const lines = [];
  const baseLine = pickLine(profile, lvl.key, food, 0);
  if (baseLine) lines.push(baseLine);
  const suppressPositive = refused || fullTriggered || lvl.key === 'dislike' || lvl.key === 'meh';
  let si = 0;
  for (const sr of specialRules) {
    if (refused) break;
    if (sr.voice === lvl.key) continue;
    if (sr.delta > 0 && suppressPositive) continue;
    const line = pickLine(profile, sr.voice, food, ++si * 0.17);
    if (line && !lines.includes(line)) lines.push(line);
    if (lines.length >= 3) break;
  }

  const rec = {
    id: 'fd' + now.toString(36) + Math.random().toString(36).slice(2, 5),
    at: now,
    date: t.dateStr,
    time: fmtTime(d),
    foodId: food.id,
    foodName: food.name,
    emoji: food.emoji,
    category: food.category,
    price: food.price,
    from: String(from || '你').slice(0, 20),
    accepted: !refused,
    score,
    level: lvl.label,
    levelKey: lvl.key,
    base,
    breakdown: deltas,
    satietyGain,
    moodDelta,
    affectionDelta,
    reaction: lines,
    reactionText: lines.join('\n'),
  };

  st.satiety = clamp(eff.satiety + satietyGain, 0, 100);
  st.mood = clamp(eff.mood + moodDelta, 0, 100);
  st.affection = clamp(Math.round(eff.affection ?? 60) + affectionDelta, 0, 100);
  st.updatedAt = now;
  st.feeds.unshift(rec);
  st.feeds = st.feeds.slice(0, 40);
  st.totals.count = (st.totals.count || 0) + 1;
  st.totals.byFood[food.id] = (st.totals.byFood[food.id] || 0) + 1;
  states[agentId] = st;
  saveStates(states);

  // 写入角色认知日志 → 进入长期记忆，下一次对话会自动带上
  try {
    appendCognitionJournal(agentId, '投喂', `${rec.from}投喂了${food.emoji}${food.name}，反馈 ${score} 分（${lvl.label}）；我的反应：${lines[0] || ''}`);
  } catch {}

  const perception = buildPerception(agentId, profile, st, now);
  return {
    ok: true,
    agentId,
    food: { id: food.id, name: food.name, emoji: food.emoji, category: food.category, price: food.price, tags: food.tags },
    result: rec,
    state: publicState(st, now, perception.mood),
    perception,
  };
}

/** 给系统提示词用的一行身体/投喂状态 */
export function getFeedStatusLine(agentId) {
  try {
    const st = loadStates()[agentId];
    const p = loadProfiles()[agentId];
    if (!st || !p) return '';
    const now = Date.now();
    const eff = effectiveState(st, now);
    const mood = perceiveMood(agentId, p);
    const last = eff.feeds[0];
    return `\n【当前投喂/身体状态】饱腹度 ${eff.satiety}/100，好感度 ${Math.round(eff.affection ?? 60)}/100（${affectionTier(Math.round(eff.affection ?? 60))}），当前情绪：${mood.label}${last ? `；最近被投喂：${last.emoji || ''}${last.foodName}（${last.date || ''}，反馈 ${last.score} 分）` : '；最近还没被投喂'}`;
  } catch { return ''; }
}

/** 地图触碰等轻互动：读取角色当前有效状态（含随时间衰减）+ 感知，没有投喂档案返回 null */
export function getAgentState(agentId) {
  const profile = loadProfiles()[agentId];
  if (!profile) return null;
  const st = normalizeState(loadStates()[agentId]);
  const now = Date.now();
  const perception = buildPerception(agentId, profile, st, now);
  return { profile, state: publicState(st, now, perception.mood), perception };
}

/** 地图触碰等轻互动：微调好感/心情（先结算衰减，再写回并把 updatedAt 设为当前时间） */
export function applyInteraction(agentId, { affection = 0, mood = 0 } = {}) {
  const profile = loadProfiles()[agentId];
  if (!profile) return null;
  const now = Date.now();
  const states = loadStates();
  const st = normalizeState(states[agentId]);
  const eff = effectiveState(st, now);
  st.satiety = eff.satiety;
  st.mood = clamp(eff.mood + mood, 0, 100);
  st.affection = clamp(Math.round(eff.affection ?? 60) + affection, 0, 100);
  st.updatedAt = now;
  states[agentId] = st;
  saveStates(states);
  const perception = buildPerception(agentId, profile, st, now);
  return { state: publicState(st, now, perception.mood), perception };
}

export function resetFeeding(agentId) {
  const states = loadStates();
  delete states[agentId];
  saveStates(states);
  return { ok: true };
}