<script setup>
import { ref, computed, watch } from 'vue';
import { api } from '../api';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  members: { type: Array, default: () => [] },
});
const emit = defineEmits(['update:modelValue']);

const overview = ref(null);
const activeId = ref('');
const activeCat = ref('全部');
const loading = ref(false);
const feeding = ref(false);
const lastResult = ref(null);
const errorMsg = ref('');

const visibleAgents = computed(() => {
  const ids = new Set((props.members || []).map(m => m.id));
  return (overview.value?.agents || []).filter(a => ids.has(a.agentId));
});
const active = computed(() => visibleAgents.value.find(a => a.agentId === activeId.value) || visibleAgents.value[0] || null);
const cats = computed(() => ['全部', ...new Set((overview.value?.foods || []).map(f => f.category))]);
const foods = computed(() => (overview.value?.foods || []).filter(f => activeCat.value === '全部' || f.category === activeCat.value));

async function load() {
  loading.value = true;
  errorMsg.value = '';
  try {
    overview.value = await api.feeding();
    if (!visibleAgents.value.some(a => a.agentId === activeId.value)) {
      activeId.value = visibleAgents.value[0]?.agentId || '';
    }
  } catch (e) {
    errorMsg.value = e.message;
  } finally {
    loading.value = false;
  }
}

watch(() => props.modelValue, v => { if (v) { lastResult.value = null; load(); } });
watch(activeId, () => { lastResult.value = null; });

async function feed(food) {
  if (feeding.value || !active.value) return;
  feeding.value = true;
  errorMsg.value = '';
  try {
    const r = await api.feed(active.value.agentId, food.id, '你');
    lastResult.value = r;
    const idx = overview.value.agents.findIndex(a => a.agentId === r.agentId);
    if (idx >= 0) {
      overview.value.agents[idx].state = r.state;
      overview.value.agents[idx].perception = r.perception;
    }
  } catch (e) {
    errorMsg.value = e.message;
  } finally {
    feeding.value = false;
  }
}

function deltaText(d) {
  return (d >= 0 ? '+' : '') + d;
}
function pct(v) { return Math.max(0, Math.min(100, Number(v) || 0)) + '%'; }
</script>

<template>
  <el-drawer
    :model-value="modelValue"
    @update:model-value="v => emit('update:modelValue', v)"
    title="🍱 投喂小厨房"
    size="460px"
    append-to-body
    class="feeding-drawer"
  >
    <div class="feed-panel">
      <div v-if="loading" class="feed-empty">正在打开小厨房…</div>
      <div v-else-if="!visibleAgents.length" class="feed-empty">
        当前会话成员里没有配置投喂档案的角色。<br />请切换到「示例 · 私有人设小组」行业的会话，或在 <code>data/profiles/feeding/profiles.json</code> 里为角色添加投喂档案后再试～
      </div>
      <template v-else>
        <!-- 角色切换 -->
        <div class="feed-tabs">
          <div v-for="a in visibleAgents" :key="a.agentId" class="feed-tab" :class="{ on: active?.agentId === a.agentId }" @click="activeId = a.agentId">
            <span class="ft-avatar">{{ a.avatar }}</span>
            <span class="ft-name">{{ a.name }}</span>
            <span class="ft-mood">{{ a.perception.mood.label }}</span>
          </div>
        </div>

        <!-- 角色状态卡 -->
        <div v-if="active" class="feed-card">
          <div class="fc-head">
            <span class="fc-avatar">{{ active.avatar }}</span>
            <div class="fc-title">
              <div class="fc-name">{{ active.name }} <small>{{ active.perception.affectionTier }} · {{ active.perception.timeSlot }}</small></div>
              <div class="fc-bio">{{ active.bio }}</div>
            </div>
          </div>
          <div class="fc-bars">
            <div class="bar-row">
              <span class="bar-label">饱腹度</span>
              <div class="bar"><div class="bar-in satiety" :style="{ width: pct(active.state.satiety) }" /></div>
              <span class="bar-val">{{ active.state.satiety }}</span>
            </div>
            <div class="bar-row">
              <span class="bar-label">心情</span>
              <div class="bar"><div class="bar-in mood" :style="{ width: pct(active.state.mood) }" /></div>
              <span class="bar-val">{{ active.state.mood }}</span>
            </div>
            <div class="bar-row">
              <span class="bar-label">好感度</span>
              <div class="bar"><div class="bar-in aff" :style="{ width: pct(active.state.affection) }" /></div>
              <span class="bar-val">{{ active.state.affection }}</span>
            </div>
          </div>
          <div class="fc-perc">
            👀 当前感知：{{ active.perception.timeSlot }}（{{ active.perception.dateStr }}）· 情绪「{{ active.perception.mood.label }}」
            <small v-if="active.perception.mood.source">来源：{{ active.perception.mood.source }}</small>
            <div v-if="active.perception.mood.reason" class="fc-reason">{{ active.perception.mood.reason }}</div>
            <div v-if="active.perception.lastFeed" class="fc-last">最近吃过：{{ active.perception.lastFeed.emoji }}{{ active.perception.lastFeed.foodName }}（{{ active.perception.lastFeed.date }} {{ active.perception.lastFeed.time }}）</div>
            <div v-else class="fc-last">最近还没被投喂</div>
          </div>
        </div>

        <!-- 分类 -->
        <div class="cat-row">
          <span v-for="c in cats" :key="c" class="cat-chip" :class="{ on: activeCat === c }" @click="activeCat = c">{{ c }}</span>
        </div>

        <!-- 食物列表 -->
        <div class="food-grid">
          <button v-for="f in foods" :key="f.id" class="food-btn" :disabled="feeding" :title="`${f.name} · ${f.tags.join('/')}`" @click="feed(f)">
            <span class="fb-emoji">{{ f.emoji }}</span>
            <span class="fb-name">{{ f.name }}</span>
            <span class="fb-meta">{{ f.price ? '¥' + f.price : '免费' }} · 饱腹+{{ f.satiety }}</span>
          </button>
        </div>
        <div v-if="feeding" class="feed-tip">正在投喂…</div>
        <div v-if="errorMsg" class="feed-error">⚠️ {{ errorMsg }}</div>

        <!-- 本次反馈 -->
        <div v-if="lastResult && lastResult.agentId === active?.agentId" class="result-card">
          <div class="rc-head">
            <span>本次投喂：{{ lastResult.food.emoji }} {{ lastResult.food.name }}</span>
            <span class="rc-score">{{ lastResult.result.score }}<small>/100</small> · {{ lastResult.result.level }}</span>
          </div>
          <div class="rc-bubble">
            <div v-for="(line, i) in lastResult.result.reaction" :key="i" class="rc-line">{{ line }}</div>
          </div>
          <div class="rc-deltas">
            <span class="rc-chip">饱腹 {{ deltaText(lastResult.result.satietyGain) }}</span>
            <span class="rc-chip">心情 {{ deltaText(lastResult.result.moodDelta) }}</span>
            <span class="rc-chip">好感 {{ deltaText(lastResult.result.affectionDelta) }}</span>
            <span class="rc-chip base">基础 40</span>
          </div>
          <div class="rc-breakdown">
            <div class="rc-bd-title">反馈量构成（记忆 / 兴趣 / 感知）</div>
            <div v-for="(d, i) in lastResult.result.breakdown" :key="i" class="rc-bd-row">
              <span class="bd-kind" :class="'k-' + d.kind">{{ d.kind }}</span>
              <span class="bd-label">{{ d.label }}</span>
              <span class="bd-delta" :class="{ neg: d.delta < 0 }">{{ deltaText(d.delta) }}</span>
              <div class="bd-reason">{{ d.reason }}</div>
            </div>
          </div>
        </div>

        <!-- 投喂记录 -->
        <div v-if="active?.state.feeds?.length" class="history">
          <div class="rc-bd-title">最近投喂记录</div>
          <div v-for="h in active.state.feeds.slice(0, 8)" :key="h.id" class="hist-row">
            <span class="hist-time">{{ h.date }} {{ h.time }}</span>
            <span class="hist-food">{{ h.emoji }} {{ h.foodName }}</span>
            <span class="hist-score" :class="{ low: h.score < 50 }">{{ h.score }} · {{ h.level }}</span>
          </div>
        </div>
        <div class="feed-foot">投喂结果会写入角色的认知日志，下次聊天她/他会记得被投喂过。</div>
      </template>
    </div>
  </el-drawer>
</template>

<style scoped>
.feed-panel { display: flex; flex-direction: column; gap: 10px; padding-bottom: 12px; }
.feed-empty { color: #9a8468; font-size: 13px; line-height: 1.8; padding: 30px 6px; text-align: center; }
.feed-tabs { display: flex; gap: 8px; }
.feed-tab { flex: 1; display: flex; align-items: center; gap: 6px; padding: 8px 10px; border-radius: 12px; background: #fff7e8; border: 1.5px solid #f0dfc4; cursor: pointer; transition: .15s; min-width: 0; }
.feed-tab:hover { border-color: #ffb76b; }
.feed-tab.on { background: #fff0d9; border-color: #ff9f43; box-shadow: 0 2px 0 #f3c58a; }
.ft-avatar { font-size: 20px; }
.ft-name { font-weight: 700; color: #5b3a1a; font-size: 13px; }
.ft-mood { margin-left: auto; font-size: 11px; color: #9a5b13; background: #ffe7c7; border-radius: 999px; padding: 1px 7px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 90px; }

.feed-card { background: #fffaf2; border: 1.5px solid #f0dfc4; border-radius: 14px; padding: 10px 12px; }
.fc-head { display: flex; gap: 10px; align-items: flex-start; }
.fc-avatar { font-size: 30px; line-height: 1.2; }
.fc-title { min-width: 0; }
.fc-name { font-weight: 800; color: #5b3a1a; font-size: 14px; }
.fc-name small { font-weight: 400; color: #b0895a; margin-left: 4px; }
.fc-bio { font-size: 12px; color: #8b7458; line-height: 1.6; margin-top: 2px; }
.fc-bars { margin-top: 8px; display: flex; flex-direction: column; gap: 5px; }
.bar-row { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: #7c6448; }
.bar-label { width: 40px; flex-shrink: 0; }
.bar { flex: 1; height: 8px; border-radius: 99px; background: #f3e6d2; overflow: hidden; }
.bar-in { height: 100%; border-radius: 99px; transition: width .25s; }
.bar-in.satiety { background: linear-gradient(90deg, #ffd08a, #ff9f43); }
.bar-in.mood { background: linear-gradient(90deg, #ffc2d1, #ff7aa2); }
.bar-in.aff { background: linear-gradient(90deg, #b7e4c7, #52b788); }
.bar-val { width: 24px; text-align: right; flex-shrink: 0; font-variant-numeric: tabular-nums; }
.fc-perc { margin-top: 8px; font-size: 12px; color: #7a5a3a; line-height: 1.6; background: #fff4e2; border-radius: 8px; padding: 6px 8px; }
.fc-perc small { color: #b0895a; margin-left: 4px; }
.fc-reason { color: #9a8468; font-size: 11.5px; margin-top: 2px; }
.fc-last { color: #9a8468; font-size: 11.5px; margin-top: 2px; }

.cat-row { display: flex; flex-wrap: wrap; gap: 5px; }
.cat-chip { font-size: 12px; padding: 2px 10px; border-radius: 999px; background: #fff; border: 1.5px solid #f0dfc4; color: #7a5a3a; cursor: pointer; transition: .15s; }
.cat-chip:hover { border-color: #ffb76b; }
.cat-chip.on { background: #ffb76b; border-color: #ffb76b; color: #5b2d00; font-weight: 700; }

.food-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; }
.food-btn { display: flex; flex-direction: column; align-items: center; gap: 1px; padding: 7px 4px 6px; border-radius: 12px; background: #fff; border: 1.5px solid #f0dfc4; cursor: pointer; transition: .15s; }
.food-btn:hover:not(:disabled) { border-color: #ff9f43; background: #fff6e8; transform: translateY(-1px); box-shadow: 0 2px 0 #f3c58a; }
.food-btn:disabled { opacity: .55; cursor: wait; }
.fb-emoji { font-size: 22px; line-height: 1.2; }
.fb-name { font-size: 12px; font-weight: 700; color: #5b3a1a; }
.fb-meta { font-size: 10px; color: #b0895a; white-space: nowrap; }
.feed-tip { font-size: 12px; color: #b45309; text-align: center; }
.feed-error { font-size: 12px; color: #b91c1c; background: #fef2f2; border-radius: 8px; padding: 5px 8px; }

.result-card { background: #fff; border: 2px solid #ffd7a6; border-radius: 14px; padding: 10px 12px; box-shadow: 0 2px 0 #f3d9b0; }
.rc-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 13px; font-weight: 700; color: #5b3a1a; }
.rc-score { color: #c2410c; font-size: 16px; white-space: nowrap; }
.rc-score small { font-weight: 400; font-size: 11px; color: #b0895a; }
.rc-bubble { margin: 8px 0 6px; background: #fff6e8; border: 1.5px solid #f3d9b0; border-radius: 12px; border-top-left-radius: 3px; padding: 8px 10px; font-size: 13px; line-height: 1.7; color: #3a2a1a; }
.rc-line + .rc-line { margin-top: 4px; padding-top: 4px; border-top: 1px dashed #f0dfc4; }
.rc-deltas { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 8px; }
.rc-chip { font-size: 11px; background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; border-radius: 999px; padding: 1px 8px; }
.rc-chip.base { background: #f5f0e8; color: #8b7458; border-color: #e7d8c2; }
.rc-bd-title { font-size: 12px; font-weight: 700; color: #6b4423; margin: 6px 0 4px; }
.rc-bd-row { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; font-size: 12px; padding: 4px 0; border-top: 1px dashed #f3e6d2; }
.bd-kind { font-size: 10.5px; border-radius: 5px; padding: 0 5px; line-height: 1.6; flex-shrink: 0; background: #fff3e0; color: #9a5b13; }
.bd-kind.k-兴趣 { background: #e0f2fe; color: #0369a1; }
.bd-kind.k-记忆 { background: #fce7f3; color: #9d174d; }
.bd-kind.k-感知 { background: #ede9fe; color: #5b21b6; }
.bd-kind.k-时间 { background: #dcfce7; color: #166534; }
.bd-label { color: #5b3a1a; font-weight: 600; }
.bd-delta { font-weight: 700; color: #047857; margin-left: auto; }
.bd-delta.neg { color: #b91c1c; }
.bd-reason { flex-basis: 100%; font-size: 11px; color: #9a8468; line-height: 1.55; }

.history { border-top: 1px dashed #f0dfc4; padding-top: 4px; }
.hist-row { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #7c6448; padding: 3px 0; }
.hist-time { color: #b0895a; font-size: 11px; width: 88px; flex-shrink: 0; }
.hist-food { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #5b3a1a; font-weight: 600; }
.hist-score { font-size: 11px; color: #047857; white-space: nowrap; }
.hist-score.low { color: #b91c1c; }
.feed-foot { font-size: 11px; color: #b0895a; text-align: center; padding-top: 4px; }
</style>