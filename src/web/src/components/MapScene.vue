<script setup>
// 像素小镇地图：可操作角色走动（WASD / 方向键 / 左下方向键按钮），碰到其他角色时按「性格 + 当前状态」弹反馈气泡
// 反馈台词与判定在 src/backend/src/map.js（台词库 data/profiles/map/voices.json），好感/心情与投喂系统共用一份状态
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { api } from '../api';
import PetSprite from './PetSprite.vue';

const props = defineProps({
  members: { type: Array, default: () => [] },
});

// ---------- 地图数据 ----------
const TILE = 40, COLS = 24, ROWS = 12, WORLD_W = COLS * TILE, WORLD_H = ROWS * TILE;
// 瓦片：',' 草地  '.' 石板路  'D' 门口  'T' 树  '~' 池塘  '#' 建筑
const RAW = [
  '######,###,###,###,#####',
  '######,###,###,###,#####',
  '######,###,###,###,#####',
  '..D...,.D.,.D.,.D.,..D..',
  '........................',
  ',,T,,,,,,,,,,,,,,,,,,T,,',
  ',,,,,,,,,,,,,,,,~~~,,,,,',
  ',,,,,,,,,,,,,,,,~~~,,,,,',
  ',,,T,,,,,,,,,,,,,,,,,T,,',
  ',,,,,,,,,,,,,,,,,,,,,,,,',
  ',,,,,,T,,,,,,,T,,,,,,,,,',
  ',,,,,,,,,,,,,,,,,,,,,,,,',
];
const BUILDINGS = [
  { x: 0, y: 0, w: 6, h: 3, name: '我们厂', icon: '🏭', roof: '#f97316', roofDark: '#c2410c', wall: '#fff1e0' },
  { x: 7, y: 0, w: 3, h: 3, name: '麻辣烫', icon: '🍲', roof: '#ef4444', roofDark: '#b91c1c', wall: '#fff1e0' },
  { x: 11, y: 0, w: 3, h: 3, name: '奶茶铺', icon: '🧋', roof: '#ec4899', roofDark: '#be185d', wall: '#fdf2f8' },
  { x: 15, y: 0, w: 3, h: 3, name: '便利店', icon: '🏪', roof: '#10b981', roofDark: '#047857', wall: '#ecfdf5' },
  { x: 19, y: 0, w: 5, h: 3, name: '宿舍楼', icon: '🏠', roof: '#6366f1', roofDark: '#4338ca', wall: '#eef2ff' },
];
const DECOS = [
  { x: 20, y: 8, emoji: '🐱', label: '小狸花', size: 22 },
  { x: 5, y: 10, emoji: '🍑', label: '桃树', size: 24 },
  { x: 20, y: 6, emoji: '🪑', label: '', size: 22 },
  { x: 17, y: 6, emoji: '🐟', label: '', size: 16 },
  { x: 4, y: 8, emoji: '🌻', label: '', size: 18 },
];
const TILE_CLASS = { '#': 'bldg', ',': 'grass', '.': 'path', D: 'door', T: 'tree', '~': 'water' };
const BLOCK = new Set(['#', 'T', '~']);
const tiles = [];
for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) tiles.push({ x, y, ch: RAW[y][x] || ',' });

const PLAYER_AGENT = {
  id: 'player', name: '你', role: '玩家', color: '#f59e0b', avatar: '🙋', catchphrase: '我来啦',
  sprite: { hair: '#4b3621', skin: '#ffe0c4', outfit: '#f59e0b', accent: '#fff7ed', hat: 'none' },
};
// 示例私有角色的默认站位：麻辣烫门口 / 奶茶铺门口
const NPC_HOMES = {
  'demo-friend': { x: 8.5 * TILE, y: 5.5 * TILE },
  'demo-colleague': { x: 12.5 * TILE, y: 5.5 * TILE },
};
const PLAYER_START = { x: 11.5 * TILE, y: 8.5 * TILE };

const PLAYER_SPEED = 170;   // px/s
const NPC_SPEED = 40;       // NPC 慢悠悠溜达
const TOUCH_DIST = 34;      // 碰到判定距离（px）

// ---------- 碰撞 ----------
function tileAt(px, py) {
  const tx = Math.floor(px / TILE), ty = Math.floor(py / TILE);
  if (tx < 0 || ty < 0 || tx >= COLS || ty >= ROWS) return '#';
  return RAW[ty][tx];
}
function canStand(px, py) {
  const r = 10;
  return !(BLOCK.has(tileAt(px - r, py - 4)) || BLOCK.has(tileAt(px + r, py - 4)) || BLOCK.has(tileAt(px - r, py + 4)) || BLOCK.has(tileAt(px + r, py + 4)));
}
function nearestWalkable(p) {
  return canStand(p.x, p.y) ? { x: p.x, y: p.y } : { x: PLAYER_START.x, y: PLAYER_START.y };
}

// ---------- 角色状态 ----------
const controlledId = ref('player');
const controlOptions = computed(() => [
  { id: 'player', name: '你', avatar: '🙋', color: PLAYER_AGENT.color },
  ...props.members.map(m => ({ id: m.id, name: m.name, avatar: m.avatar || '🙂', color: m.color || '#888' })),
]);
const controlled = computed(() => (controlledId.value === 'player'
  ? PLAYER_AGENT
  : props.members.find(m => m.id === controlledId.value) || PLAYER_AGENT));

const player = reactive({ x: PLAYER_START.x, y: PLAYER_START.y });
const npcs = ref([]);
const logs = ref([]);
const stateCards = reactive({}); // agentId -> { state, perception, avatar }
const cards = computed(() => props.members.map(m => ({ agent: m, info: stateCards[m.id] || null })));

// ---------- 尺寸自适应 ----------
const viewportEl = ref(null);
const scale = ref(1);
let ro = null;
function updateScale() {
  const el = viewportEl.value;
  if (!el) return;
  const w = el.clientWidth || WORLD_W;
  scale.value = Math.max(0.4, Math.min(1.12, w / WORLD_W));
}

// ---------- 输入 ----------
const held = reactive({ up: false, down: false, left: false, right: false });
const dpad = reactive({ up: false, down: false, left: false, right: false });
const KEY_DIR = { w: 'up', arrowup: 'up', s: 'down', arrowdown: 'down', a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right' };

function isTyping(e) {
  const t = e.target;
  if (!t) return false;
  const tag = (t.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable;
}
function onKeyDown(e) {
  if (isTyping(e)) return;
  const dir = KEY_DIR[String(e.key || '').toLowerCase()];
  if (dir) { held[dir] = true; e.preventDefault(); }
}
function onKeyUp(e) {
  const dir = KEY_DIR[String(e.key || '').toLowerCase()];
  if (dir) held[dir] = false;
}
function onWindowBlur() { held.up = held.down = held.left = held.right = false; }

function pressDir(dir) { dpad[dir] = true; }
function releaseDir(dir) { dpad[dir] = false; }
function active(dir) { return held[dir] || dpad[dir]; }

// ---------- 角色初始化 ----------
function clearActorTimers() {
  for (const n of npcs.value) {
    clearTimeout(n.bubbleTimer);
    clearTimeout(n.floatTimer);
    clearTimeout(n.hopTimer);
  }
}
function initActors() {
  clearActorTimers();
  npcs.value = [];
  props.members.filter(m => m.id !== controlledId.value).forEach((m, i) => {
    const fallback = { x: (3 + i * 2) * TILE + TILE / 2, y: 5.5 * TILE };
    const home = nearestWalkable(NPC_HOMES[m.id] ? { ...NPC_HOMES[m.id] } : fallback);
    npcs.value.push({
      id: m.id, agent: m, home, x: home.x, y: home.y,
      nextMoveAt: 0, target: null, cooldownUntil: 0, asking: false,
      hop: false, bubble: null, float: null,
    });
  });
  const start = nearestWalkable(controlledId.value === 'player' ? { ...PLAYER_START } : { ...(NPC_HOMES[controlledId.value] || PLAYER_START) });
  player.x = start.x; player.y = start.y;
}
function resetPositions() { initActors(); }

// ---------- 移动 ----------
const TOUCH_KEY = 'map:touch:' + Math.random().toString(36).slice(2);

function movePlayer(dt) {
  let vx = 0, vy = 0;
  if (active('left')) vx -= 1;
  if (active('right')) vx += 1;
  if (active('up')) vy -= 1;
  if (active('down')) vy += 1;
  if (!vx && !vy) return;
  const len = Math.hypot(vx, vy);
  vx /= len; vy /= len;
  const step = PLAYER_SPEED * dt;
  const nx = player.x + vx * step;
  if (canStand(nx, player.y)) player.x = nx;
  const ny = player.y + vy * step;
  if (canStand(player.x, ny)) player.y = ny;
  for (const n of npcs.value) checkTouch(n);
}

function checkTouch(n) {
  if (n.asking) return;
  const now = performance.now();
  if (now < n.cooldownUntil) return;
  const d = Math.hypot(n.x - player.x, n.y - player.y);
  if (d > TOUCH_DIST) return;
  triggerTouch(n);
}

function pushPlayerAway(n) {
  const dx = player.x - n.x, dy = player.y - n.y;
  const d = Math.hypot(dx, dy) || 1;
  const nx = player.x + (dx / d) * 14, ny = player.y + (dy / d) * 14;
  if (canStand(nx, player.y)) player.x = nx;
  if (canStand(player.x, ny)) player.y = ny;
}

function deltaTextOf(r) {
  const parts = [];
  if (r.affectionDelta) parts.push('❤ 好感 +' + r.affectionDelta);
  if (r.moodDelta) parts.push('心情 ' + (r.moodDelta > 0 ? '+' : '') + r.moodDelta);
  return parts.join(' · ');
}

async function triggerTouch(n) {
  n.asking = true;
  n.cooldownUntil = performance.now() + 1400;
  pushPlayerAway(n);
  const from = controlled.value;
  try {
    const r = await api.mapTouch(n.id, from.id, from.name);
    const delta = deltaTextOf(r);
    n.bubble = {
      lines: r.lines || [],
      tag: r.categoryLabel + (delta ? ' · ' + delta : ''),
      reason: r.reason || '',
    };
    clearTimeout(n.bubbleTimer);
    n.bubbleTimer = setTimeout(() => { n.bubble = null; }, 5200);
    n.hop = true;
    clearTimeout(n.hopTimer);
    n.hopTimer = setTimeout(() => { n.hop = false; }, 420);
    if (r.state) stateCards[n.id] = { state: r.state, perception: r.perception, avatar: n.agent.avatar };
    if (r.affectionDelta || r.moodDelta) {
      n.float = { key: Date.now() + Math.random(), text: delta };
      clearTimeout(n.floatTimer);
      const key = n.float.key;
      n.floatTimer = setTimeout(() => { if (n.float && n.float.key === key) n.float = null; }, 1000);
    }
    logs.value.unshift({
      key: TOUCH_KEY + Date.now() + Math.random(),
      at: Date.now(),
      from: from.name,
      to: r.agentName,
      color: n.agent.color,
      category: r.categoryLabel,
      line: (r.lines || []).join(' / '),
      delta,
      reason: r.reason || '',
    });
    logs.value = logs.value.slice(0, 16);
  } catch (e) {
    n.bubble = { lines: ['（' + e.message + '）'], tag: '触碰失败', reason: '' };
    clearTimeout(n.bubbleTimer);
    n.bubbleTimer = setTimeout(() => { n.bubble = null; }, 3200);
  } finally {
    n.asking = false;
  }
}

// NPC 在家附近慢悠悠溜达
function updateNpcs(dt, t) {
  for (const n of npcs.value) {
    if (n.bubble) continue; // 说话时停住
    if (t < n.nextMoveAt) continue;
    if (!n.target) {
      const ang = Math.random() * Math.PI * 2, dist = 22 + Math.random() * 60;
      const tx = n.home.x + Math.cos(ang) * dist;
      const ty = n.home.y + Math.sin(ang) * dist * 0.7;
      if (!canStand(tx, ty)) { n.nextMoveAt = t + 500; continue; }
      n.target = { x: tx, y: ty };
    }
    const dx = n.target.x - n.x, dy = n.target.y - n.y;
    const d = Math.hypot(dx, dy);
    if (d < 2) { n.target = null; n.nextMoveAt = t + 2200 + Math.random() * 3600; continue; }
    const step = Math.min(d, NPC_SPEED * dt);
    const nx = n.x + (dx / d) * step, ny = n.y + (dy / d) * step;
    if (canStand(nx, ny)) { n.x = nx; n.y = ny; } else { n.target = null; n.nextMoveAt = t + 800; }
  }
}

// ---------- 主循环 ----------
let raf = 0, lastT = 0, alive = true;
function tick(t) {
  if (!alive) return;
  const dt = lastT ? Math.min(0.05, (t - lastT) / 1000) : 0;
  lastT = t;
  if (dt > 0) {
    movePlayer(dt);
    updateNpcs(dt, t);
  }
  raf = requestAnimationFrame(tick);
}

// ---------- 投喂状态（饱腹/心情/好感） ----------
async function loadStates() {
  try {
    const o = await api.feeding();
    for (const a of o.agents || []) {
      if (props.members.some(m => m.id === a.agentId)) {
        stateCards[a.agentId] = { state: a.state, perception: a.perception, avatar: a.avatar };
      }
    }
  } catch {}
}

onMounted(() => {
  initActors();
  loadStates();
  updateScale();
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(updateScale);
    if (viewportEl.value) ro.observe(viewportEl.value);
  }
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);
  raf = requestAnimationFrame(tick);
});

onBeforeUnmount(() => {
  alive = false;
  cancelAnimationFrame(raf);
  window.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('keyup', onKeyUp);
  window.removeEventListener('blur', onWindowBlur);
  ro?.disconnect();
  clearActorTimers();
});

watch(() => props.members.map(m => m.id).join('|'), () => {
  if (controlledId.value !== 'player' && !props.members.some(m => m.id === controlledId.value)) controlledId.value = 'player';
  loadStates();
  initActors();
});
watch(controlledId, () => { initActors(); });

// ---------- 展示辅助 ----------
function pct(v) { return Math.max(0, Math.min(100, Number(v) || 0)) + '%'; }
function timeStr(ts) { return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
const tileClassOf = ch => TILE_CLASS[ch] || 'grass';
</script>

<template>
  <div class="map-scene">
    <div class="map-toolbar">
      <span class="mt-title">🗺️ 像素小镇</span>
      <span class="mt-ctl">
        操作角色：
        <button v-for="o in controlOptions" :key="o.id" class="mt-chip" :class="{ on: controlledId === o.id }"
                :style="{ '--c': o.color }" @click="controlledId = o.id">{{ o.avatar }} {{ o.name }}</button>
      </span>
      <span class="mt-hint">WASD / 方向键 走动，碰到角色会按 ta 的<b>性格 + 当前状态</b>给反馈</span>
      <button class="mt-reset" @click="resetPositions">↺ 回到起点</button>
    </div>

    <div class="map-main">
      <div class="map-viewport" ref="viewportEl" :style="{ height: WORLD_H * scale + 'px' }">
        <div class="map-world" :style="{ width: WORLD_W + 'px', height: WORLD_H + 'px', transform: `translateX(-50%) scale(${scale})` }">
          <!-- 瓦片 -->
          <div v-for="t in tiles" :key="t.x + '-' + t.y" class="tile" :class="['t-' + tileClassOf(t.ch), 'ck-' + ((t.x + t.y) % 2), t.ch === ',' ? 'fl-' + ((t.x * 7 + t.y * 13) % 7) : '']"
               :style="{ left: t.x * TILE + 'px', top: t.y * TILE + 'px', width: TILE + 'px', height: TILE + 'px' }">
            <template v-if="t.ch === 'T'"><i class="tree-trunk" /><i class="tree-crown" /></template>
            <template v-if="t.ch === '~'"><i class="wave" /></template>
          </div>

          <!-- 建筑 -->
          <div v-for="b in BUILDINGS" :key="b.name" class="bldg"
               :style="{ left: b.x * TILE + 'px', top: b.y * TILE + 'px', width: b.w * TILE + 'px', height: b.h * TILE + 'px', '--roof': b.roof, '--roof-d': b.roofDark, '--wall': b.wall }">
            <div class="bldg-roof" />
            <div class="bldg-wall">
              <div class="bldg-win" />
              <div class="bldg-sign">{{ b.icon }} {{ b.name }}</div>
              <div class="bldg-door" />
            </div>
          </div>

          <!-- 小装饰 -->
          <div v-for="d in DECOS" :key="d.x + '-' + d.y + '-' + d.emoji" class="deco"
               :style="{ left: (d.x + 0.5) * TILE + 'px', top: (d.y + 0.5) * TILE + 'px', fontSize: d.size + 'px' }">
            <span class="deco-emoji">{{ d.emoji }}</span>
            <span v-if="d.label" class="deco-label">{{ d.label }}</span>
          </div>

          <!-- NPC -->
          <div v-for="n in npcs" :key="n.id" class="actor npc" :class="{ hop: n.hop }"
               :style="{ left: n.x + 'px', top: n.y + 'px', zIndex: Math.round(n.y) + 10 }">
            <div v-if="n.bubble" class="bubble-stack" :style="{ '--c': n.agent.color }">
              <div class="bubble-tag" :title="n.bubble.reason">{{ n.bubble.tag }}</div>
              <div v-for="(line, i) in n.bubble.lines" :key="i" class="npc-bubble">{{ line }}</div>
            </div>
            <div v-if="n.float" :key="n.float.key" class="floater">{{ n.float.text }}</div>
            <PetSprite :agent="n.agent" :state="n.bubble ? 'speaking' : 'idle'" :size="44" />
            <div class="actor-name" :style="{ borderColor: n.agent.color }">
              <span class="dot" :style="{ background: n.agent.color }" />{{ n.agent.name }}
            </div>
          </div>

          <!-- 玩家操控的角色 -->
          <div class="actor player" :style="{ left: player.x + 'px', top: player.y + 'px', zIndex: Math.round(player.y) + 12 }">
            <PetSprite :agent="controlled" state="idle" :size="44" />
            <div class="actor-name you" :style="{ borderColor: controlled.color }">
              {{ controlledId === 'player' ? '你（操控中）' : controlled.name + '（操控中）' }}
            </div>
          </div>
        </div>

        <!-- 方向键（鼠标 / 触屏） -->
        <div class="dpad">
          <button class="dp up" aria-label="上" @pointerdown.prevent="pressDir('up')" @pointerup="releaseDir('up')" @pointerleave="releaseDir('up')" @pointercancel="releaseDir('up')">▲</button>
          <button class="dp left" aria-label="左" @pointerdown.prevent="pressDir('left')" @pointerup="releaseDir('left')" @pointerleave="releaseDir('left')" @pointercancel="releaseDir('left')">◀</button>
          <button class="dp down" aria-label="下" @pointerdown.prevent="pressDir('down')" @pointerup="releaseDir('down')" @pointerleave="releaseDir('down')" @pointercancel="releaseDir('down')">▼</button>
          <button class="dp right" aria-label="右" @pointerdown.prevent="pressDir('right')" @pointerup="releaseDir('right')" @pointerleave="releaseDir('right')" @pointercancel="releaseDir('right')">▶</button>
        </div>
      </div>

      <aside class="map-side">
        <div class="ms-title">👀 角色状态 <small>随投喂 / 触碰变化</small></div>
        <div v-for="c in cards" :key="c.agent.id" class="ms-card" :style="{ '--c': c.agent.color }">
          <div class="ms-head">
            <span class="ms-avatar">{{ c.info?.avatar || c.agent.avatar || '🙂' }}</span>
            <b>{{ c.agent.name }}</b>
            <span class="ms-mood">{{ c.info?.perception?.mood?.label || '暂无投喂档案' }}</span>
          </div>
          <template v-if="c.info">
            <div class="ms-bar"><span>饱腹</span><div class="bar"><i class="sat" :style="{ width: pct(c.info.state.satiety) }" /></div><b>{{ c.info.state.satiety }}</b></div>
            <div class="ms-bar"><span>心情</span><div class="bar"><i class="mood" :style="{ width: pct(c.info.state.mood) }" /></div><b>{{ c.info.state.mood }}</b></div>
            <div class="ms-bar"><span>好感</span><div class="bar"><i class="aff" :style="{ width: pct(c.info.state.affection) }" /></div><b>{{ c.info.state.affection }}</b></div>
          </template>
          <div v-else class="ms-nofile">通用反馈（口头禅）</div>
        </div>

        <div class="ms-title">💬 互动记录</div>
        <div v-if="!logs.length" class="ms-empty">走到角色身边碰一下，看看 ta 的反应～<br /><small>（连续撞同一个角色会触发“不耐烦”）</small></div>
        <div v-for="l in logs" :key="l.key" class="ms-log" :title="l.reason">
          <div class="ml-head">
            <span class="ml-who">{{ l.from }} → <b :style="{ color: l.color }">{{ l.to }}</b></span>
            <span class="ml-tag">{{ l.category }}</span>
            <span class="ml-time">{{ timeStr(l.at) }}</span>
          </div>
          <div class="ml-line">{{ l.line }}</div>
          <div v-if="l.delta" class="ml-delta">{{ l.delta }}</div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.map-scene { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px 10px; }
.map-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12px; color: #7a5a3a; }
.mt-title { font-weight: 800; color: #6b4423; font-size: 13px; }
.mt-ctl { display: inline-flex; align-items: center; gap: 4px; }
.mt-chip { font-size: 12px; padding: 1px 9px; border-radius: 999px; background: #fff; border: 1.5px solid var(--c, #ccc); color: var(--c, #666); cursor: pointer; font-weight: 700; transition: .15s; }
.mt-chip:hover { filter: brightness(.96); }
.mt-chip.on { background: var(--c, #ffb76b); color: #fff; box-shadow: 0 1px 0 rgba(0, 0, 0, .12); }
.mt-hint { color: #9a8468; }
.mt-hint b { color: #8a4b12; }
.mt-reset { margin-left: auto; font-size: 12px; padding: 2px 10px; border-radius: 999px; background: #fff7e8; border: 1.5px solid #f0d7b3; color: #8a5a2b; cursor: pointer; font-weight: 600; }
.mt-reset:hover { border-color: #e9a55c; }

.map-main { display: flex; gap: 10px; align-items: flex-start; }
.map-viewport { position: relative; flex: 1 1 auto; min-width: 0; overflow: hidden; border-radius: 12px; border: 3px solid #d9b88a; background: #b9e4a0; box-shadow: inset 0 6px 12px -8px rgba(120, 70, 20, .35); }
.map-world { position: absolute; left: 50%; top: 0; transform-origin: top center; background: #b9e4a0; }

/* ---------- 瓦片 ---------- */
.tile { position: absolute; box-sizing: border-box; }
.t-grass, .t-tree, .t-bldg { background-color: #b9e4a0; }
.t-grass.ck-1, .t-tree.ck-1 { background-color: #b0da96; }
.t-bldg { background-color: #b0da96; }
.t-path, .t-door { background-color: #f2e2c2; box-shadow: inset -1px -1px 0 #e2cda3, inset 1px 1px 0 #fbf1dd; }
.t-path.ck-1, .t-door.ck-1 { background-color: #eddbbb; }
.t-water { background: linear-gradient(180deg, #93d9f6, #63bfe9); box-shadow: inset 0 0 0 1px #57b0da; overflow: hidden; }
.wave { position: absolute; left: 8px; top: 9px; width: 18px; height: 3px; border-radius: 3px; background: #e3f6ff; opacity: .6; animation: wave 2.6s ease-in-out infinite; }
@keyframes wave { 0%, 100% { transform: translateX(-3px); opacity: .4; } 50% { transform: translateX(4px); opacity: .9; } }

/* 草地小花 */
.fl-1::after, .fl-2::after, .fl-3::after { content: ''; position: absolute; width: 4px; height: 4px; border-radius: 1px; }
.fl-1::after { left: 8px; top: 10px; background: #fff7d6; box-shadow: 0 0 0 1px #f0cf6c; }
.fl-2::after { right: 9px; bottom: 8px; background: #ffd1dc; box-shadow: 0 0 0 1px #f48fb1; }
.fl-3::after { left: 14px; bottom: 10px; background: #fff; box-shadow: 0 0 0 1px #c5b3f5; }

/* 树 */
.tree-trunk { position: absolute; left: 50%; bottom: 3px; width: 7px; height: 12px; margin-left: -3.5px; background: #8a5a2b; border-radius: 1px; }
.tree-crown { position: absolute; left: 50%; bottom: 11px; width: 30px; height: 26px; margin-left: -15px; border-radius: 50% 50% 46% 46%; background: radial-gradient(circle at 35% 30%, #8fd96f, #4fa64a 70%); box-shadow: inset -3px -3px 0 rgba(0, 0, 0, .08); }

/* ---------- 建筑 ---------- */
.bldg { position: absolute; z-index: 3; box-sizing: border-box; display: flex; flex-direction: column; filter: drop-shadow(0 3px 0 rgba(90, 60, 20, .22)); }
.bldg-roof { height: 40%; background: repeating-linear-gradient(90deg, var(--roof) 0 16px, var(--roof-d) 16px 32px); border-radius: 8px 8px 2px 2px; box-shadow: inset 0 -4px 0 var(--roof-d), inset 0 3px 0 rgba(255, 255, 255, .25); }
.bldg-wall { flex: 1; position: relative; background: var(--wall); border: 2px solid rgba(120, 80, 30, .22); border-top: none; border-radius: 0 0 5px 5px; display: flex; align-items: flex-start; justify-content: center; overflow: hidden; }
.bldg-sign { margin-top: 4px; background: #fff; border: 1.5px solid var(--roof-d); color: #4b2a10; font-size: 12px; font-weight: 800; padding: 0 6px; border-radius: 6px; white-space: nowrap; box-shadow: 0 1px 0 rgba(0, 0, 0, .12); z-index: 2; }
.bldg-door { position: absolute; left: 50%; bottom: 0; width: 22px; height: 42%; max-height: 30px; margin-left: -11px; background: linear-gradient(#a9713a, #7c4a1e); border-radius: 4px 4px 0 0; box-shadow: inset 0 0 0 2px #5f3714; }
.bldg-win { position: absolute; left: 12px; right: 12px; bottom: 16px; height: 13px; background: repeating-linear-gradient(90deg, #cfeaff 0 14px, transparent 14px 26px); border-radius: 2px; opacity: .9; }

/* ---------- 小装饰 ---------- */
.deco { position: absolute; transform: translate(-50%, -50%); z-index: 2; display: flex; flex-direction: column; align-items: center; pointer-events: none; line-height: 1.1; }
.deco-label { font-size: 10px; background: rgba(255, 255, 255, .85); padding: 0 4px; border-radius: 6px; color: #7a4e1d; white-space: nowrap; margin-top: 1px; }

/* ---------- 角色 ---------- */
.actor { position: absolute; transform: translate(-50%, -100%); display: flex; flex-direction: column; align-items: center; pointer-events: none; }
.actor.hop { animation: actor-hop .42s ease; }
@keyframes actor-hop { 0%, 100% { transform: translate(-50%, -100%); } 45% { transform: translate(-50%, -122%); } }
.actor-name { margin-top: -4px; font-size: 11px; font-weight: 700; white-space: nowrap; color: #4b3320; background: #fffaf2; border: 1.5px solid; border-radius: 999px; padding: 0 7px; display: flex; align-items: center; gap: 3px; box-shadow: 0 1px 0 rgba(0, 0, 0, .1); }
.actor-name.you { background: #fff3d6; color: #92400e; }
.actor-name .dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; flex-shrink: 0; }

.bubble-stack { position: absolute; bottom: calc(100% - 2px); left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 3px; width: max-content; max-width: 220px; z-index: 30; }
.bubble-tag { font-size: 10px; background: #fff7e8; border: 1.5px solid #f0d7b3; color: #8a5a2b; border-radius: 999px; padding: 0 7px; white-space: nowrap; }
.npc-bubble { background: #fff; border: 2px solid color-mix(in srgb, var(--c, #f3c6d8) 50%, #fff); color: #3a2a1a; font-size: 12.5px; line-height: 1.45; padding: 4px 9px; border-radius: 12px; border-top-left-radius: 4px; box-shadow: 0 2px 0 #ecd2ab; white-space: normal; text-align: center; max-width: 220px; }
.floater { position: absolute; top: 2px; right: -10px; font-size: 12px; font-weight: 800; color: #e11d48; text-shadow: 0 1px 0 #fff, 0 0 3px #fff; animation: floatUp .95s ease forwards; white-space: nowrap; z-index: 35; }
@keyframes floatUp { from { transform: translateY(0); opacity: 1; } to { transform: translateY(-26px); opacity: 0; } }

/* ---------- 方向键 ---------- */
.dpad { position: absolute; left: 10px; bottom: 10px; display: grid; grid-template-columns: repeat(3, 38px); grid-template-rows: repeat(2, 38px); gap: 4px; z-index: 20; touch-action: none; user-select: none; }
.dp { width: 38px; height: 38px; border-radius: 10px; border: 2px solid #d9b88a; background: rgba(255, 252, 245, .9); color: #8a5a2b; font-size: 14px; font-weight: 800; cursor: pointer; box-shadow: 0 2px 0 #d9b88a; display: flex; align-items: center; justify-content: center; padding: 0; touch-action: none; }
.dp:active { transform: translateY(2px); box-shadow: none; background: #ffe7c7; }
.dp.up { grid-column: 2; grid-row: 1; }
.dp.left { grid-column: 1; grid-row: 2; }
.dp.down { grid-column: 2; grid-row: 2; }
.dp.right { grid-column: 3; grid-row: 2; }

/* ---------- 侧栏 ---------- */
.map-side { width: 196px; flex-shrink: 0; display: flex; flex-direction: column; gap: 6px; max-height: 520px; overflow-y: auto; padding-right: 2px; }
.ms-title { font-size: 12px; font-weight: 800; color: #6b4423; margin-top: 2px; }
.ms-title small { font-weight: 400; color: #a08c72; font-size: 10.5px; margin-left: 3px; }
.ms-card { background: #fffaf2; border: 1.5px solid #f0dfc4; border-left: 4px solid var(--c, #ffb76b); border-radius: 10px; padding: 6px 8px; }
.ms-head { display: flex; align-items: center; gap: 5px; font-size: 12.5px; color: #5b3a1a; }
.ms-avatar { font-size: 16px; }
.ms-mood { margin-left: auto; font-size: 10.5px; color: #9a5b13; background: #ffe7c7; border-radius: 999px; padding: 0 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 88px; }
.ms-bar { display: flex; align-items: center; gap: 5px; font-size: 11px; color: #7c6448; margin-top: 4px; }
.ms-bar > span { width: 26px; flex-shrink: 0; }
.ms-bar > b { width: 22px; text-align: right; flex-shrink: 0; font-variant-numeric: tabular-nums; }
.bar { flex: 1; height: 7px; border-radius: 99px; background: #f3e6d2; overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: 99px; transition: width .25s; }
.bar i.sat { background: linear-gradient(90deg, #ffd08a, #ff9f43); }
.bar i.mood { background: linear-gradient(90deg, #ffc2d1, #ff7aa2); }
.bar i.aff { background: linear-gradient(90deg, #b7e4c7, #52b788); }
.ms-nofile { font-size: 11px; color: #a08c72; margin-top: 3px; }
.ms-empty { font-size: 12px; color: #9a8468; line-height: 1.7; background: #fffaf2; border: 1px dashed #f0dfc4; border-radius: 10px; padding: 8px; }
.ms-empty small { color: #b09a7e; font-size: 11px; }
.ms-log { background: #fff; border: 1px solid #f0e2cc; border-radius: 10px; padding: 5px 8px; }
.ml-head { display: flex; align-items: center; gap: 4px; font-size: 11px; color: #7c6448; }
.ml-who { font-weight: 600; }
.ml-tag { background: #fff3e0; color: #9a5b13; border-radius: 5px; padding: 0 5px; font-size: 10.5px; }
.ml-time { margin-left: auto; color: #b09a7e; font-size: 10px; }
.ml-line { font-size: 12.5px; color: #3a2a1a; line-height: 1.55; margin-top: 2px; }
.ml-delta { font-size: 11px; color: #e11d48; font-weight: 700; margin-top: 1px; }

@media (max-width: 1180px) {
  .map-main { flex-direction: column; }
  .map-viewport { width: 100%; }
  .map-side { width: 100%; max-height: 180px; flex-direction: row; flex-wrap: wrap; align-items: flex-start; }
  .map-side .ms-title { flex-basis: 100%; margin-top: 0; }
  .ms-card { flex: 1 1 180px; }
  .ms-log { flex: 1 1 200px; }
}
</style>