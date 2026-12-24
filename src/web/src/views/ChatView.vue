<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, subscribeStream } from '../api';
import { renderMarkdown } from '../api/markdown';
import { useAppStore } from '../store';
import PetSprite from '../components/PetSprite.vue';
import FeedingPanel from '../components/FeedingPanel.vue';
import MapScene from '../components/MapScene.vue';

const store = useAppStore();
const router = useRouter();
const route = useRoute();

const groups = ref([]);
const currentId = ref(null);
const group = ref(null);
const input = ref('');
const thinking = ref({});      // agentId -> state
const sending = ref(false);
const streaming = ref(false);
const leftCollapsed = ref(false);
const rightCollapsed = ref(false);
const feedOpen = ref(false);
const mapMode = ref(false);   // 地图模式：像素小镇里走动、触碰角色触发性格反馈（示例私有行业默认打开）
const logEl = ref(null);
const inputEl = ref(null);
let unsub = null;

onMounted(async () => {
  await store.loadAll();
  await loadGroups();
  // 从「行业」页跳转过来：切到该行业并新建会话
  const q = route.query.industry;
  if (q && store.industryById[q]) { router.replace({ path: '/' }); await setIndustry(q, true); }
});
onBeforeUnmount(() => unsub?.());

/** 当前选中的行业（'software' 等；'' 表示全部 / 未分类） */
const industry = ref('');
const showAll = ref(false);
const agentCache = reactive({}); // 记录会话里出现过但不在当前列表的角色（显示用）

async function loadGroups() {
  const r = await api.groups();
  groups.value = r.groups;
  const last = localStorage.getItem('ta_group');
  const lastGroup = groups.value.find(g => g.id === last) || groups.value[0];
  if (lastGroup) {
    industry.value = lastGroup.industry || '';
    await selectGroup(lastGroup.id);
  } else {
    industry.value = store.industries[0]?.id || '';
    await createGroup();
  }
}

async function createGroup(indId) {
  const ind = store.industryById[indId ?? industry.value];
  const r = await api.createGroup({ industry: ind?.id || '', leadAgent: ind?.leadAgent, memberIds: ind?.memberIds });
  groups.value.unshift({ id: r.group.id, industry: r.group.industry, title: r.group.title, updatedAt: Date.now(), count: 0, preview: '', members: r.group.memberIds.length });
  await selectGroup(r.group.id);
}

/** 切换行业：新建该行业会话（使用该行业的角色团队） */
async function setIndustry(id, forceNew = false) {
  industry.value = id;
  showAll.value = false;
  localStorage.setItem('ta_industry', id || '');
  if (forceNew || group.value?.industry !== (id || '')) await createGroup(id);
}

const visibleGroups = computed(() => (showAll.value ? groups.value : groups.value.filter(g => (g.industry || '') === (industry.value || ''))));

async function selectGroup(id) {
  unsub?.();
  currentId.value = id;
  localStorage.setItem('ta_group', id);
  thinking.value = {};
  const r = await api.group(id);
  group.value = r.group;
  industry.value = r.group.industry || '';
  mapMode.value = industry.value === 'demo-private'; // 示例私有行业默认进入地图；其他行业保留座位视图，可手动切换
  // 载入会话里出现过的角色（可能不在当前行业列表里）
  for (const m of group.value.messages) {
    if (m.agentId && !store.agentById[m.agentId] && !agentCache[m.agentId]) {
      api.agents().then(a => { const f = a.agents.find(x => x.id === m.agentId); if (f) agentCache[m.agentId] = f; });
    }
    if (m.live) thinking.value[m.agentId] = 'thinking';
  }
  unsub = subscribeStream(id, onEvent);
  scrollToBottom();
}

async function removeGroup(g) {
  try {
    await ElMessageBox.confirm(`删除会话「${g.title}」？`, '确认', { type: 'warning' });
  } catch { return; }
  await api.deleteGroup(g.id);
  groups.value = groups.value.filter(x => x.id !== g.id);
  if (currentId.value === g.id) {
    if (visibleGroups.value.length) await selectGroup(visibleGroups.value[0].id); else await createGroup();
  }
}

function onEvent(ev) {
  if (!group.value) return;
  const msgs = group.value.messages;
  if (ev.type === 'message') {
    if (!msgs.find(m => m.id === ev.message.id)) msgs.push(ev.message);
    updateGroupList(ev.message);
  } else if (ev.type === 'delta') {
    const m = msgs.find(m => m.id === ev.messageId);
    if (m) m.text += ev.text;
  } else if (ev.type === 'status') {
    thinking.value[ev.agentId] = ev.state === 'thinking' ? 'thinking' : '';
    if (ev.state !== 'thinking') setTimeout(() => { if (thinking.value[ev.agentId] !== 'thinking') thinking.value[ev.agentId] = ''; }, 1200);
  } else if (ev.type === 'tool_start') {
    const m = msgs.find(m => m.id === ev.messageId);
    if (m) { m.steps = m.steps || []; m.steps.push({ name: ev.name, args: ev.args, output: null, running: true }); }
    thinking.value[ev.agentId] = 'working';
  } else if (ev.type === 'tool_end') {
    const m = msgs.find(m => m.id === ev.messageId);
    const s = m?.steps?.find(x => x.running);
    if (s) { s.output = ev.output; s.running = false; }
    thinking.value[ev.agentId] = 'thinking';
  } else if (ev.type === 'finalizing') {
    const m = msgs.find(m => m.id === ev.messageId);
    if (m) m.finalizing = true;
  } else if (ev.type === 'message_update') {
    // 最终输出处理器审校完成后替换正文
    const m = msgs.find(m => m.id === ev.messageId);
    if (m) { m.text = ev.text; m.finalizing = false; m.humanized = !!ev.humanized; }
  } else if (ev.type === 'done') {
    const m = msgs.find(m => m.id === ev.messageId);
    if (m) { m.live = false; m.finalizing = false; if (ev.model) m.model = ev.model; } // 记录实际回答的模型（免费模型限流时可能已自动回退）
    thinking.value[ev.agentId] = '';
    updateGroupList(m);
  } else if (ev.type === 'error') {
    const m = msgs.find(m => m.id === ev.messageId);
    if (m) { m.live = false; m.error = ev.error; }
    thinking.value[ev.agentId] = '';
    ElMessage.error((store.agentById[ev.agentId]?.name || 'Agent') + ' 出错了：' + ev.error.split('\n')[0]);
  } else if (ev.type === 'stopped') {
    streaming.value = false;
    for (const m of msgs) if (m.live) { m.live = false; }
    thinking.value = {};
  }
  scrollToBottom();
}

function updateGroupList(m) {
  if (!m) return;
  const g = groups.value.find(x => x.id === currentId.value);
  if (!g) return;
  g.updatedAt = Date.now();
  const text = m.role === 'user' ? m.content : m.text || m.content || '';
  g.preview = text.slice(0, 60);
  if (g.title === '新会话' && m.role === 'user') g.title = m.content.replace(/\s+/g, ' ').slice(0, 24);
  if (group.value) group.value.title = g.title;
}

async function send() {
  const text = input.value.trim();
  if (!text || sending.value || !currentId.value) return;
  sending.value = true;
  try {
    await api.sendMessage(currentId.value, text);
    input.value = '';
    streaming.value = true;
    await nextTick(); scrollToBottom();
    // 如果 SSE 没连上（例如被代理缓冲），兜底轮询一次
    setTimeout(async () => {
      if (group.value && group.value.messages.some(m => m.live)) await refreshLenient();
    }, 4000);
  } catch (e) { ElMessage.error(e.message); }
  finally { sending.value = false; inputEl.value?.focus(); }
}

async function refreshLenient() {
  try {
    const r = await api.group(currentId.value);
    // 只更新仍在 live 的消息，避免覆盖流式内容
    for (const m of r.group.messages) {
      const local = group.value.messages.find(x => x.id === m.id);
      if (local && local.live) { local.text = m.text || local.text; }
    }
  } catch {}
}

async function stop() {
  if (!currentId.value) return;
  await api.stop(currentId.value);
  streaming.value = false;
  ElMessage.info('已停止当前发言');
}

async function resetChat() {
  try { await ElMessageBox.confirm('清空当前会话的所有对话？', '确认', { type: 'warning' }); } catch { return; }
  await api.reset(currentId.value);
  group.value.messages = [];
  thinking.value = {};
}

async function summarize() {
  if (!currentId.value || !group.value?.messages.length) return ElMessage.warning('还没有对话内容');
  await api.summary(currentId.value);
  streaming.value = true;
  scrollToBottom();
}

function onKeydown(e) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
}

/** 点击角色名 / @ 按钮，插入 @名字 */
function mention(a) {
  const el = inputEl.value;
  const name = '@' + a.name + ' ';
  if (!el) { input.value += name; return; }
  const pos = el.selectionStart ?? input.value.length;
  input.value = input.value.slice(0, pos) + name + input.value.slice(pos);
  nextTick(() => { el.focus(); el.setSelectionRange(pos + name.length, pos + name.length); });
}

function pickSpeaker(a) {
  // 点击小宠物：直接以 @ 开头
  if (!input.value.startsWith('@' + a.name)) {
    input.value = input.value.replace(/^(@\S+\s+)+/, '');
    input.value = '@' + a.name + ' ' + input.value;
  }
  inputEl.value?.focus();
}

function scrollToBottom() {
  nextTick(() => { if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight; });
}

// 成员越多，小宠物越小，保证办公室不超过两排、把纵向空间留给聊天记录
const petSize = computed(() => {
  const n = members.value.length;
  if (n <= 6) return 72;
  if (n <= 10) return 60;
  if (n <= 16) return 48;
  return 44;
});
const lookupAgent = id => store.agentById[id] || agentCache[id];
const members = computed(() => (group.value?.memberIds || []).map(lookupAgent).filter(Boolean));
const industryAgents = computed(() => store.industryAgents(industry.value));
const leadAgent = computed(() => store.agentById[group.value?.leadAgent]);
const isBusy = computed(() => Object.values(thinking.value).some(v => v === 'thinking' || v === 'working') || (group.value?.messages || []).some(m => m.live));
const quickPrompts = computed(() => store.industryById[industry.value]?.prompts || []);

// 工具步骤折叠：默认只显示最近 4 步（含正在运行的），展开后显示全部
const expandedSteps = reactive(new Set());
function toggleSteps(id) { expandedSteps.has(id) ? expandedSteps.delete(id) : expandedSteps.add(id); }
function visibleSteps(m) {
  const steps = m.steps || [];
  if (expandedSteps.has(m.id) || steps.length <= 4) return steps;
  const running = steps.filter(s => s.running);
  const rest = steps.filter(s => !s.running).slice(-(4 - running.length));
  return [...rest, ...running];
}

const setTitle = async () => {
  const t = prompt('新会话标题', group.value.title);
  if (t) { await api.updateGroup(currentId.value, { title: t }); group.value.title = t; const g = groups.value.find(x => x.id === currentId.value); if (g) g.title = t; }
};

function relTime(ts) {
  if (!ts) return '';
  const d = Date.now() - ts;
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return new Date(ts).toLocaleDateString();
}
const agentOf = m => lookupAgent(m.agentId) || { name: m.agentId, color: '#888', avatar: '🤖', role: 'Agent' };
const petState = a => thinking.value[a.id] || 'idle';
function vehicleIcon(v) {
  if (!v) return '';
  if (v === '自行车') return '🚲';
  if (v === '电动车') return '🛵';
  if (v === '汽车') return '🚗';
  return '🚗';
}
</script>

<template>
  <div class="office-layout" :class="{ 'left-off': leftCollapsed, 'right-off': rightCollapsed }">
    <!-- 左侧：会话列表 -->
    <aside class="side-left">
      <div class="side-head">
        <div class="brand"><span class="logo">🧸</span><span>像素团队办公室</span></div>
        <el-button type="primary" round size="small" @click="createGroup()">＋ 新会话</el-button>
      </div>
      <div class="ind-switch">
        <div v-for="i in store.industries" :key="i.id" class="ind-chip" :class="{ on: industry === i.id }" :style="{ '--c': i.color }"
             @click="setIndustry(i.id)" :title="`切到「${i.name}」并新建会话`">
          <span class="ind-ic">{{ i.icon }}</span><span class="ind-nm">{{ i.name }}</span>
        </div>
        <div class="ind-chip all" :class="{ on: showAll }" @click="showAll = !showAll" title="显示全部会话">📚 全部会话</div>
      </div>
      <div class="group-list">
        <div v-if="!visibleGroups.length" class="gi-empty">该行业还没有会话，点「新会话」开始吧</div>
        <div v-for="g in visibleGroups" :key="g.id" class="group-item" :class="{ active: g.id === currentId }" @click="selectGroup(g.id)">
          <div class="gi-top">
            <span class="gi-title">{{ g.title || '新会话' }}</span>
            <span class="gi-del" title="删除" @click.stop="removeGroup(g)">✕</span>
          </div>
          <div class="gi-preview">{{ g.preview || '开始和团队聊聊吧…' }}</div>
          <div class="gi-meta"><span>{{ relTime(g.updatedAt) }}</span><span>{{ g.members ?? g.memberIds?.length ?? 0 }} 位成员</span></div>
        </div>
      </div>
      <div class="side-foot">
        <div class="status-dot" :class="{ ok: store.backendOk }" />
        {{ store.backendOk ? '网关已连接' : '后端未连接' }}
        <span class="gw">{{ store.gateway }}</span>
      </div>
    </aside>

    <!-- 中间：办公室 -->
    <section class="stage">
      <div class="office-head">
        <div class="oh-left">
          <el-button text size="small" @click="leftCollapsed = !leftCollapsed">{{ leftCollapsed ? '☰' : '◀' }}</el-button>
          <span class="ind-badge" v-if="store.industryById[industry]" :style="{ '--c': store.industryById[industry].color }">{{ store.industryById[industry].icon }} {{ store.industryById[industry].name }}</span>
          <h2 class="oh-title" @dblclick="setTitle">{{ group?.title || '新会话' }}</h2>
          <span class="pill" v-if="leadAgent">主导：{{ leadAgent.name }}</span>
          <span class="pill dim count-pill">{{ (group?.memberIds || []).length }} 位伙伴</span>
        </div>
        <div class="oh-right">
          <el-button size="small" :type="mapMode ? 'warning' : ''" plain @click="mapMode = !mapMode">{{ mapMode ? '🏢 座位' : '🗺️ 地图' }}</el-button>
          <el-button size="small" @click="feedOpen = true">🍱 投喂</el-button>
          <el-button size="small" @click="summarize" :disabled="isBusy">📋 生成纪要</el-button>
          <el-button size="small" :disabled="!isBusy" @click="stop">⏹ 停止</el-button>
          <el-button size="small" @click="resetChat">↺ 清空</el-button>
          <el-button size="small" @click="rightCollapsed = !rightCollapsed">{{ rightCollapsed ? '配置 ◀' : '▶' }}</el-button>
        </div>
      </div>

      <div class="room" :class="{ dense: members.length > 16, 'map-mode': mapMode }">
        <MapScene v-if="mapMode" :key="'map-' + currentId" :members="members" />
        <template v-else>
        <div class="wall">
          <div class="window"><div class="sun" /><div class="cloud c1" /><div class="cloud c2" /></div>
          <div class="wall-right">
            <div class="board">
              <span class="board-title">📌 团队公告</span>
              <span class="board-line">@角色 指派任务，可同时 @多位</span>
              <span class="board-line hide-md">· 不 @ 时由「{{ leadAgent?.name || '主导角色' }}」先回复</span>
              <span class="board-line hide-sm">· 角色之间会自动 [[SEND]] 协同转达</span>
            </div>
            <div class="clock">{{ new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }}</div>
          </div>
        </div>
        <div class="floor">
          <div v-if="!members.length" class="floor-empty">
            {{ store.backendOk ? '正在加载角色…' : '后端未连接，角色加载失败，请确认后端服务已启动后刷新' }}
          </div>
          <div v-for="a in members" :key="a.id" class="desk" :class="{ selected: input.startsWith('@' + a.name), busy: petState(a) !== 'idle' }"
               @click="pickSpeaker(a)" :style="{ '--c': a.color }" :title="`${a.name} · ${a.role}\n「${a.catchphrase}」`">
            <div class="pet-wrap">
              <PetSprite :agent="a" :state="petState(a)" :size="petSize" />
              <span v-if="petState(a) === 'thinking'" class="state-badge">💭 思考中</span>
              <span v-else-if="petState(a) === 'working'" class="state-badge working">🔧 工具中</span>
            </div>
            <div class="desk-name" :style="{ borderColor: a.color }">
              <span class="dot" :style="{ background: a.color }" />
              <span class="dn-text">{{ a.name }} <small>{{ a.role }}</small></span>
            </div>
            <div v-if="petState(a) === 'idle'" class="catch-bubble">「{{ a.catchphrase }}」</div>
            <div v-if="a.id === group?.leadAgent" class="lead-badge">主导</div>
          </div>
        </div>
        </template>
      </div>

      <!-- 对话区 -->
      <div class="chat-wrap">
        <div ref="logEl" class="log">
          <div v-if="!group?.messages.length" class="empty">
            <div class="empty-title">👋 欢迎来到{{ store.industryById[industry]?.name || '像素团队办公室' }}办公室</div>
            <div class="empty-sub">点击小宠物选择发言对象，或直接输入消息（默认由主导角色先回复）</div>
            <div class="quick">
              <div v-for="q in quickPrompts" :key="q" class="quick-item" @click="input = q + ' '">{{ q }}</div>
            </div>
          </div>
          <div v-for="m in group?.messages" :key="m.id" class="msg" :class="[m.role, { live: m.live }]">
            <template v-if="m.role === 'user'">
              <div class="msg-avatar user">🙋</div>
              <div class="msg-body">
                <div class="msg-meta"><b>你</b><span>{{ relTime(m.at) }}</span></div>
                <div class="bubble user-bubble">{{ m.content }}</div>
              </div>
            </template>
            <template v-else>
              <div class="msg-avatar" :style="{ background: agentOf(m).color + '22', borderColor: agentOf(m).color }">
                <span>{{ agentOf(m).avatar }}</span>
              </div>
              <div class="msg-body">
                <div class="msg-meta">
                  <b :style="{ color: agentOf(m).color }">{{ agentOf(m).name }}</b>
                  <span class="role-tag">{{ agentOf(m).role }}</span>
                  <span v-if="m.fromId !== 'user'" class="from-tag">↩ 来自 {{ m.from }}</span>
                  <span v-if="m.model && m.model !== agentOf(m).model" class="from-tag" :title="`已从 ${agentOf(m).model} 自动回退`">⚡ 回退 {{ m.model }}</span>
                  <span>{{ relTime(m.at) }}</span>
                </div>
                <div v-if="m.steps?.length" class="steps" :class="{ expanded: expandedSteps.has(m.id) }">
                  <div v-for="(s, i) in visibleSteps(m)" :key="i" class="step" :class="{ running: s.running }">
                    <span class="step-ico">{{ s.running ? '⏳' : '🔧' }}</span>
                    <code>{{ s.name }}</code>
                    <span class="step-args" v-if="s.args?.expression">({{ s.args.expression }})</span>
                    <span class="step-args" v-else-if="s.args?.path">({{ s.args.path }})</span>
                    <span class="step-out" v-if="s.output !== null">→ {{ String(s.output).slice(0, 80) }}</span>
                  </div>
                  <div v-if="m.steps.length > 4" class="step-toggle" @click="toggleSteps(m.id)">
                    {{ expandedSteps.has(m.id) ? '收起' : `共 ${m.steps.length} 步，展开全部 ▾` }}
                  </div>
                </div>
                <div v-if="m.error" class="bubble agent-bubble error-bubble">⚠️ {{ m.error }}</div>
                <div v-if="m.text" class="bubble agent-bubble md" v-html="renderMarkdown(m.text)" />
                <div v-else-if="m.live" class="bubble agent-bubble typing"><span></span><span></span><span></span></div>
                <div v-if="m.finalizing" class="finalize-tag">✨ 最终输出审校中…</div>
                <div v-else-if="m.humanized" class="finalize-tag done">✨ 已由最终输出处理器审校（仅面向用户的自然语言）</div>
                <div v-if="m.note" class="note">📝 {{ m.note }}</div>
              </div>
            </template>
          </div>
        </div>

        <div class="composer">
          <div class="mention-bar">
            <span class="mb-label">@ 点名：</span>
            <span v-for="a in members" :key="a.id" class="mention-chip" :style="{ '--c': a.color }" @click="mention(a)">{{ a.name }}</span>
            <span class="mention-chip all" @click="input += '@所有人 '">所有人</span>
          </div>
          <div class="composer-row">
            <el-input ref="inputEl" v-model="input" type="textarea" :autosize="{ minRows: 2, maxRows: 8 }" resize="none"
                      placeholder="输入消息，Enter 发送，Shift+Enter 换行。@角色名 可以指定发言对象…" @keydown="onKeydown" />
            <div class="composer-btns">
              <el-button v-if="isBusy" type="danger" round @click="stop">停止</el-button>
              <el-button type="primary" round :loading="sending" :disabled="!input.trim()" @click="send">发送 ➤</el-button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 右侧：当前会话配置 -->
    <aside class="side-right">
      <div class="panel-title">会话设置</div>
      <el-form label-position="top" size="small">
        <el-form-item label="会话标题">
          <el-input v-model="group.title" v-if="group"  @change="api.updateGroup(currentId, { title: group.title })" />
        </el-form-item>
        <el-form-item label="主导角色（未 @ 时由谁先回复）">
          <el-select v-model="group.leadAgent" v-if="group" @change="v => api.updateGroup(currentId, { leadAgent: v })" style="width:100%">
            <el-option v-for="a in members" :key="a.id" :label="`${a.avatar} ${a.name} · ${a.role}`" :value="a.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="在场成员">
          <el-checkbox-group v-model="group.memberIds" v-if="group" @change="v => api.updateGroup(currentId, { memberIds: v })" class="member-check">
            <el-checkbox v-for="a in industryAgents" :key="a.id" :value="a.id">
              <span :style="{ color: a.color }">{{ a.avatar }} {{ a.name }}</span> <small>{{ a.role }}</small>
            </el-checkbox>
          </el-checkbox-group>
        </el-form-item>
        <el-form-item label="最终输出审校（Humanizer）">
          <el-switch v-model="group.finalize" v-if="group" @change="v => api.updateGroup(currentId, { finalize: v })" />
          <div class="sub">开启后，仅对回复用户的自然语言做一次去 AI 味审校；角色之间 [[SEND]] 的协同消息、代码块、报错与证据不处理</div>
        </el-form-item>
        <div class="panel-title">模型剩余额度</div>
        <div class="quota-entry" @click="router.push('/settings')">
          <span>📊 查看书生 / 云知声 / 七牛剩余总量</span>
          <span class="qe-arrow">→</span>
        </div>
        <div class="panel-title">成员档案</div>
        <div v-for="a in members" :key="a.id" class="member-card" :style="{ borderLeftColor: a.color }">
          <div class="mc-head" @click="mention(a)">
            <PetSprite :agent="a" :state="petState(a)" :size="40" />
            <div>
              <div><b>{{ a.name }}</b> <small>{{ a.role }}</small></div>
              <div class="mc-quote">「{{ a.catchphrase }}」</div>
            </div>
          </div>
          <div class="mc-info">
            <div v-if="a.vehicle">🚗 座驾：{{ vehicleIcon(a.vehicle) }} {{ a.vehicle }}</div>
            <div>🧠 <code>{{ a.model }}</code></div>
            <div>🧰 {{ a.tools?.length ? a.tools.join(' / ') : '无内置工具' }}</div>
            <div>🔌 MCP：{{ a.mcpServers?.length ? a.mcpServers.join(' / ') : '无' }}</div>
            <div>🧩 技能：{{ a.skills?.length ? a.skills.join(' / ') : '无（仅全局交流规范）' }}</div>
          </div>
          <div v-if="a.perfectPartner" class="mc-partner" @click="router.push({ path: '/agents', query: { id: a.perfectPartner.agentId, industry: a.perfectPartner.industry } })">
            💞 完美伴侣：{{ a.perfectPartner.avatar }} <b>{{ a.perfectPartner.name }}</b> <small>· {{ a.perfectPartner.tagline }}</small>
          </div>
          <el-button size="small" text @click="router.push(`/agents?id=${a.id}`)">编辑角色 →</el-button>
        </div>
      </el-form>
    </aside>

    <FeedingPanel v-model="feedOpen" :members="members" />
  </div>
</template>

<style scoped>
.office-layout { display: grid; grid-template-columns: 250px 1fr 290px; height: 100%; transition: grid-template-columns .2s; }
.office-layout.left-off { grid-template-columns: 0 1fr 290px; }
.office-layout.right-off { grid-template-columns: 250px 1fr 0; }
.office-layout.left-off .side-left, .office-layout.right-off .side-right { overflow: hidden; padding: 0; border: none; }

.side-left { background: #fffaf2; border-right: 1px solid #f0e2cc; display: flex; flex-direction: column; min-width: 0; }
.side-head { padding: 14px 12px 10px; display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.brand { display: flex; align-items: center; gap: 5px; font-weight: 800; font-size: 14px; color: #6b4423; white-space: nowrap; }
.logo { font-size: 20px; }
.ind-switch { padding: 0 10px 8px; display: flex; flex-direction: column; gap: 5px; }
.ind-chip { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: 10px; font-size: 13px; color: #7a5a3a; cursor: pointer; background: #fff; border: 1.5px solid #f0e2cc; transition: .15s; }
.ind-chip:hover { border-color: var(--c, #f6c98e); }
.ind-chip.on { background: color-mix(in srgb, var(--c) 14%, #fff); border-color: var(--c); font-weight: 700; color: #4b3320; }
.ind-chip.all { --c: #8b7458; }
.ind-ic { font-size: 17px; }
.ind-nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ind-badge { font-size: 12px; padding: 2px 9px; border-radius: 999px; background: color-mix(in srgb, var(--c, #f08a24) 18%, #fff); color: #5b3a1a; border: 1.5px solid var(--c, #f08a24); white-space: nowrap; font-weight: 600; }
.gi-empty { font-size: 12px; color: #b09a7e; padding: 12px 6px; text-align: center; }
.group-list { flex: 1; overflow-y: auto; padding: 4px 10px; }
.group-item { padding: 10px 10px; border-radius: 12px; cursor: pointer; margin-bottom: 6px; background: #fff; border: 1px solid transparent; transition: .15s; }
.group-item:hover { border-color: #f6c98e; }
.group-item.active { background: #fff3e0; border-color: #ffb76b; box-shadow: 0 2px 0 #f3c58a; }
.gi-top { display: flex; justify-content: space-between; align-items: center; }
.gi-title { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 170px; }
.gi-del { opacity: 0; color: #c2410c; font-size: 12px; padding: 0 3px; }
.group-item:hover .gi-del { opacity: .7; }
.gi-preview { font-size: 12px; color: #9a8468; margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gi-meta { font-size: 11px; color: #bfa98c; margin-top: 4px; display: flex; justify-content: space-between; }
.side-foot { padding: 10px 14px; font-size: 12px; color: #8b7458; border-top: 1px dashed #eeddc5; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.status-dot { width: 8px; height: 8px; border-radius: 50%; background: #ef4444; }
.status-dot.ok { background: #22c55e; box-shadow: 0 0 0 3px #bbf7d0; }
.gw { color: #bfa98c; font-size: 11px; }

.stage { display: flex; flex-direction: column; min-width: 0; min-height: 0; background: #fdf6ea; }
.office-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 8px 14px; border-bottom: 1px solid #f0e2cc; background: #fffaf2; }
.oh-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
.oh-left > * { flex-shrink: 0; }
.oh-left .oh-title { flex-shrink: 1; min-width: 40px; }
.oh-right { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.oh-right :deep(.el-button + .el-button) { margin-left: 0; }
.oh-title { margin: 0; font-size: 16px; color: #5b3a1a; cursor: default; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pill { font-size: 12px; background: #ffe7c7; color: #9a5b13; padding: 2px 10px; border-radius: 999px; white-space: nowrap; }
.pill.dim { background: #f3ede3; color: #8b7458; }

/* ---------- 房间（紧凑版：矮墙面 + 自适应网格座位） ---------- */
.room { flex-shrink: 0; display: flex; flex-direction: column; border-bottom: 3px solid #d9b88a; background: #fbe2c0; }
.room.dense .desk-name small { display: none; }
.room.dense .desk-name { font-size: 12px; padding: 1px 10px; }
.wall { height: 54px; flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 0 16px; background: linear-gradient(#fff1dc, #fbe2c0); border-bottom: 2px solid #ecd0a6; overflow: hidden; }
.wall-right { display: flex; align-items: center; gap: 12px; min-width: 0; }
.window { position: relative; width: 68px; height: 36px; flex-shrink: 0; background: linear-gradient(#bfe6ff, #e8f7ff); border: 4px solid #fff; border-radius: 7px; box-shadow: 0 2px 0 #e2c9a6, inset 0 0 0 2px #cfe9ff; overflow: hidden; }
.window::before, .window::after { content: ''; position: absolute; background: #fff; }
.window::before { left: 50%; top: 0; bottom: 0; width: 3px; margin-left: -1.5px; }
.window::after { top: 50%; left: 0; right: 0; height: 3px; margin-top: -1.5px; }
.sun { position: absolute; right: 5px; top: 3px; width: 10px; height: 10px; border-radius: 50%; background: #ffd34d; box-shadow: 0 0 0 3px #ffe89a55; }
.cloud { position: absolute; height: 5px; background: #fff; border-radius: 5px; animation: drift 16s linear infinite; }
.cloud.c1 { width: 16px; left: 6px; top: 4px; }
.cloud.c2 { width: 12px; left: 22px; top: 22px; animation-duration: 22s; }
@keyframes drift { from { transform: translateX(-12px); } to { transform: translateX(52px); } }

.board { display: flex; align-items: center; gap: 10px; min-width: 0; background: #fff; border: 2px solid #c98f52; border-radius: 8px; padding: 3px 10px; box-shadow: 0 2px 0 #a8703a; white-space: nowrap; overflow: hidden; }
.board-title { font-weight: 700; color: #8a5a2b; font-size: 12px; flex-shrink: 0; }
.board-line { font-size: 11.5px; color: #7c6448; overflow: hidden; text-overflow: ellipsis; }
.clock { flex-shrink: 0; font-family: ui-monospace, monospace; font-size: 12px; color: #b0895a; background: #fff6e6; border: 1px solid #ecd3ae; padding: 1px 7px; border-radius: 6px; }

.floor { display: grid; grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); gap: 6px 2px; padding: 8px 8px 10px; max-height: 244px; overflow-y: auto; overflow-x: hidden;
  background: repeating-linear-gradient(90deg, #f0d2a4 0 46px, #e6c28f 46px 48px), #eed0a0;
  box-shadow: inset 0 8px 12px -8px rgba(120, 70, 20, .35); }

.desk { position: relative; display: flex; flex-direction: column; align-items: center; min-width: 0; padding: 3px 2px 2px; border-radius: 10px; cursor: pointer; transition: transform .15s, background .15s, box-shadow .15s; }
.desk:hover { transform: translateY(-3px); background: rgba(255, 250, 242, .55); }
.desk.selected { background: rgba(255, 250, 242, .8); box-shadow: inset 0 0 0 2px var(--c, #ffb76b); }
.pet-wrap { position: relative; display: flex; justify-content: center; }
.desk-name { margin-top: 2px; font-size: 11.5px; font-weight: 700; white-space: nowrap; max-width: 100%; overflow: hidden; color: #4b3320; background: #fffaf2; border: 1.5px solid; border-radius: 999px; padding: 0 7px; display: flex; align-items: center; gap: 3px; box-shadow: 0 1px 0 rgba(0,0,0,.08); }
.dn-text { overflow: hidden; text-overflow: ellipsis; }
.desk-name small { font-weight: 400; color: #9a8468; font-size: 10px; }
.desk-name .dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; display: inline-block; }
.state-badge { position: absolute; top: -11px; left: 50%; transform: translateX(-50%); background: #fff; border: 1.5px solid #f0d7b3; color: #8a5a2b; font-size: 10px; line-height: 1.5; padding: 0 5px; border-radius: 999px; white-space: nowrap; box-shadow: 0 1px 2px rgba(0,0,0,.12); z-index: 4; }
.state-badge.working { border-color: #f5b95c; color: #b45309; }
.catch-bubble { position: absolute; bottom: calc(100% - 6px); left: 50%; transform: translate(-50%, 6px); opacity: 0; pointer-events: none; background: #fff; border: 2px solid #f0d7b3; color: #7a4e1d; font-size: 11.5px; line-height: 1.4; padding: 3px 8px; border-radius: 10px; max-width: 180px; white-space: normal; text-align: center; box-shadow: 0 2px 0 #ecd2ab; transition: .18s; z-index: 6; }
.desk:hover .catch-bubble, .desk.selected .catch-bubble { opacity: 1; transform: translate(-50%, 0); }
.lead-badge { position: absolute; top: -3px; right: 2px; background: #ffb76b; color: #5b2d00; font-size: 10px; line-height: 1.5; padding: 0 5px; border-radius: 999px; font-weight: 700; z-index: 5; box-shadow: 0 1px 2px rgba(0,0,0,.12); }
.floor-empty { grid-column: 1 / -1; text-align: center; color: #8a5a2b; font-size: 13px; padding: 18px 10px; background: rgba(255, 250, 242, .6); border-radius: 10px; }

/* ---------- 对话 ---------- */
.chat-wrap { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.log { flex: 1; overflow-y: auto; padding: 14px 18px 8px; }
.empty { text-align: center; padding: 12px 10px; }
.empty-title { font-size: 19px; font-weight: 800; color: #6b4423; }
.empty-sub { color: #9a8468; margin: 6px 0 14px; font-size: 13px; }
.quick { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; max-width: 760px; margin: 0 auto; }
.quick-item { text-align: left; background: #fff; border: 1px solid #f0dfc4; border-radius: 12px; padding: 9px 12px; font-size: 13px; color: #5b4429; cursor: pointer; transition: .15s; }
.quick-item:hover { border-color: #ffb76b; background: #fff6e8; transform: translateY(-1px); }

.msg { display: flex; gap: 10px; margin-bottom: 14px; }
.msg-avatar { width: 38px; height: 38px; border-radius: 12px; display: flex; align-items: center; justify-content: center; font-size: 20px; border: 2px solid; flex-shrink: 0; background: #fff; }
.msg-avatar.user { border-color: #fdba74; background: #fff3e0; }
.msg-body { min-width: 0; max-width: 88%; }
.msg-meta { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #a08c72; margin-bottom: 4px; flex-wrap: wrap; }
.msg-meta b { font-size: 13px; }
.role-tag { background: #f3ebe0; padding: 0 6px; border-radius: 6px; color: #8b7458; }
.from-tag { background: #e0f2fe; color: #0369a1; padding: 0 6px; border-radius: 6px; }
.bubble { border-radius: 14px; padding: 10px 14px; font-size: 14px; line-height: 1.7; word-break: break-word; }
.user-bubble { background: linear-gradient(#ffc98a, #ffb870); color: #4a2600; border-top-right-radius: 4px; white-space: pre-wrap; font-weight: 500; box-shadow: 0 2px 0 #e09a50; }
.agent-bubble { background: #fff; border: 1px solid #f0e2cc; border-top-left-radius: 4px; box-shadow: 0 2px 0 #ecd9bd; color: #3a2a1a; }
.error-bubble { background: #fef2f2; border-color: #fecaca; color: #b91c1c; white-space: pre-wrap; font-size: 13px; }
.md :deep(p) { margin: 4px 0; }
.md :deep(h1), .md :deep(h2), .md :deep(h3) { margin: 10px 0 4px; font-size: 15px; color: #5b3a1a; }
.md :deep(pre) { background: #2b2118; color: #f8e7d0; padding: 10px 12px; border-radius: 10px; overflow-x: auto; font-size: 12.5px; }
.md :deep(code) { background: #fbeedb; padding: 1px 5px; border-radius: 4px; font-size: 12.5px; }
.md :deep(pre code) { background: none; padding: 0; }
.md :deep(table) { border-collapse: collapse; margin: 6px 0; font-size: 13px; display: block; overflow-x: auto; }
.md :deep(th), .md :deep(td) { border: 1px solid #ecd9bd; padding: 4px 8px; }
.md :deep(th) { background: #fff3e0; }
.md :deep(blockquote) { margin: 6px 0; padding: 4px 10px; border-left: 3px solid #ffb76b; background: #fff8ec; color: #8a5a2b; border-radius: 4px; }
.md :deep(ul), .md :deep(ol) { padding-left: 20px; margin: 4px 0; }
.typing span { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #d6a56e; margin-right: 4px; animation: bounce 1s infinite; }
.typing span:nth-child(2) { animation-delay: .15s; }
.typing span:nth-child(3) { animation-delay: .3s; }
@keyframes bounce { 0%, 100% { transform: translateY(0); opacity: .4; } 50% { transform: translateY(-4px); opacity: 1; } }
.steps { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; }
.step-toggle { font-size: 12px; color: #b0895a; cursor: pointer; width: fit-content; padding: 1px 4px; }
.step-toggle:hover { color: #8a5a2b; text-decoration: underline; }
.step { font-size: 12px; background: #f5f0e8; border-radius: 8px; padding: 3px 8px; color: #6b5a45; display: inline-flex; gap: 5px; align-items: center; width: fit-content; max-width: 100%; }
.step.running { background: #fff3d6; }
.step code { color: #b45309; font-weight: 600; }
.step-args { color: #8b7458; }
.step-out { color: #4b5563; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 320px; }
.note { font-size: 12px; color: #8a5a2b; margin-top: 6px; background: #fff8ec; border-radius: 8px; padding: 4px 8px; white-space: pre-wrap; }
.finalize-tag { font-size: 11.5px; color: #8b7458; margin-top: 4px; }
.finalize-tag.done { color: #0f766e; }
.side-right .sub { font-size: 11.5px; color: #a08c72; line-height: 1.5; margin-top: 4px; }

.composer { padding: 8px 14px 12px; background: #fffaf2; border-top: 1px solid #f0e2cc; }
.mention-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 6px; }
.mb-label { font-size: 12px; color: #9a8468; }
.mention-chip { font-size: 12px; padding: 1px 9px; border-radius: 999px; background: #fff; border: 1.5px solid var(--c, #ccc); color: var(--c, #666); cursor: pointer; font-weight: 600; transition: .15s; }
.mention-chip:hover { background: var(--c, #eee); color: #fff; }
.mention-chip.all { --c: #8b7458; }
.composer-row { display: flex; gap: 10px; align-items: flex-end; }
.composer-row :deep(.el-textarea__inner) { border-radius: 14px; background: #fff; }
.composer-btns { display: flex; gap: 6px; }

.side-right { background: #fffaf2; border-left: 1px solid #f0e2cc; padding: 12px 14px; overflow-y: auto; min-width: 0; }
.panel-title { font-weight: 700; color: #6b4423; margin: 4px 0 10px; font-size: 14px; }
.quota-entry { display: flex; justify-content: space-between; align-items: center; gap: 6px; padding: 8px 10px; margin-bottom: 10px; border-radius: 10px; background: #fff7e8; border: 1.5px solid #f3d9b0; color: #8a4b12; font-size: 12.5px; font-weight: 600; cursor: pointer; transition: .15s; }
.quota-entry:hover { border-color: #e9a55c; background: #fff3df; }
.qe-arrow { color: #c96a10; }
.member-check { display: flex; flex-direction: column; gap: 2px; }
.member-card { background: #fff; border: 1px solid #f0e2cc; border-left: 4px solid; border-radius: 10px; padding: 8px 10px; margin-bottom: 8px; }
.mc-head { display: flex; align-items: center; gap: 8px; cursor: pointer; }
.mc-quote { font-size: 12px; color: #9a8468; }
.mc-info { font-size: 12px; color: #7c6448; margin: 6px 0 2px; line-height: 1.8; word-break: break-all; }
.mc-partner { font-size: 12px; color: #9d3c5a; background: #fff1f5; border: 1px dashed #f8b4c8; border-radius: 8px; padding: 4px 8px; margin: 4px 0 2px; cursor: pointer; line-height: 1.6; }
.mc-partner:hover { background: #ffe6ee; }
.mc-partner small { color: #b07088; }
.mc-info code { font-size: 11px; background: #fbeedb; padding: 0 4px; border-radius: 4px; }

@media (max-width: 1440px) {
  .count-pill { display: none; }
}
@media (max-width: 1320px) {
  .board-line.hide-md { display: none; }
}
@media (max-width: 1100px) {
  .office-layout { grid-template-columns: 0 1fr 0; }
  .side-left, .side-right { display: none; }
  .office-layout.left-off { grid-template-columns: 0 1fr 0; }
  .office-layout.right-off { grid-template-columns: 0 1fr 0; }
  .board-line.hide-sm { display: none; }
  .floor { grid-template-columns: repeat(auto-fill, minmax(88px, 1fr)); }
}
</style>
