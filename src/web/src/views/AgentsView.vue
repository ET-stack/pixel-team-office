<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api';
import { useAppStore } from '../store';
import PetSprite from '../components/PetSprite.vue';

const store = useAppStore();
const route = useRoute();
const router = useRouter();

const selectedId = ref(null);
const form = ref(null);
const isNew = ref(false);
const saving = ref(false);
const testing = ref(false);
const testInput = ref('');
const testOutput = ref('');
const testProtocol = ref('');

const BUILTIN_TOOLS = [
  { name: 'current_time', label: '当前时间' },
  { name: 'calc', label: '计算器' },
  { name: 'search_kb', label: '知识库检索' },
  { name: 'write_note', label: '记笔记' },
  { name: 'read_file', label: '读取文件' },
  { name: 'write_file', label: '写入文件' },
  { name: 'list_dir', label: '列出目录' },
  { name: 'run_cmd', label: '执行命令' },
  { name: 'color_palette', label: '生成配色' },
  { name: 'read_skill', label: '读取技能' },
  { name: 'update_self', label: '更新认知日志' },
];
// 技能预览 & 批量启停
const skillDialog = ref(false);
const skillDetail = ref(null);
const applyingSkill = ref('');
async function openSkill(id) {
  try { const r = await api.skill(id); skillDetail.value = r.skill; skillDialog.value = true; }
  catch (e) { ElMessage.error(e.message); }
}
async function applySkillAll(id, enabled) {
  applyingSkill.value = id;
  try {
    const r = await api.applySkill(id, { enabled });
    ElMessage.success(`${enabled ? '已为全部角色启用' : '已为全部角色停用'}「${id}」（${r.changed} 个角色有变化）`);
    await store.loadAll();
    if (form.value) {
      form.value.skills = form.value.skills || [];
      const has = form.value.skills.includes(id);
      if (enabled && !has) form.value.skills.push(id);
      if (!enabled && has) form.value.skills = form.value.skills.filter(x => x !== id);
    }
  } catch (e) { ElMessage.error(e.message); }
  finally { applyingSkill.value = ''; }
}
const AVATARS = ['📝', '🏛️', '💻', '🔍', '🛠️', '🎨', '📊', '🧪', '📣', '💰', '⚖️', '🧑‍💼', '🤖', '🦊', '🐱', '🐰', '🐼', '🧙', '👩‍🔬', '🕵️'];
const SPRITE_COLORS = ['#ff8a3d', '#3b82f6', '#10b981', '#8b5cf6', '#ef4444', '#ec4899', '#0ea5e9', '#f59e0b', '#14b8a6', '#6366f1'];
const HATS = [
  { v: 'none', l: '无' }, { v: 'glasses', l: '眼镜' }, { v: 'helmet', l: '安全帽' }, { v: 'beret', l: '贝雷帽' }, { v: 'headphones', l: '耳机' }, { v: 'magnifier', l: '放大镜' },
];
const VEHICLES = [
  { v: '', l: '无（不设置）' },
  { v: '自行车', l: '🚲 自行车' },
  { v: '电动车', l: '🛵 电动车' },
  { v: '汽车', l: '🚗 汽车' },
];
function vehicleIcon(v) {
  if (!v) return '';
  if (v === '自行车') return '🚲';
  if (v === '电动车') return '🛵';
  if (v === '汽车') return '🚗';
  return '🚗';
}
const MCP_PRESET_PROMPT = '你是{name}，是团队里的{title}。\n性格：{persona}\n口头禅：{catchphrase}\n\n职责：\n1. ...\n\n输出要求：中文，结构清晰。';

const mcpServers = computed(() => store.mcp.servers || {});
const previewAgent = computed(() => ({ ...form.value, color: form.value?.color }));
// 模型下拉分组：Claude Code 免费网关模型（书生/云知声/七牛）在前，本地兜底在后
const FREE_MODEL_RE = /^(intern|unisound|qiniu)\//;
const freeModelOptions = computed(() => {
  const list = store.freeModels?.length ? store.freeModels : (store.models || []).filter(m => FREE_MODEL_RE.test(m));
  return [...new Set(list)];
});
const localModelOptions = computed(() => {
  if (store.localModels?.length) return store.localModels;
  return (store.models || []).filter(m => !FREE_MODEL_RE.test(m));
});
const extraModelOptions = computed(() => (store.models || []).filter(m => !freeModelOptions.value.includes(m) && !localModelOptions.value.includes(m)));
const dirty = ref(false);
const filterInd = ref(route.query.industry || '');

const filteredAgents = computed(() => (filterInd.value ? store.industryAgents(filterInd.value) : store.agents));
let suppressFilterSelect = false;
watch(filterInd, async v => {
  if (isNew.value) return;
  if (suppressFilterSelect) { suppressFilterSelect = false; return; }
  if (selectedId.value && filteredAgents.value.some(a => a.id === selectedId.value)) return;
  const first = filteredAgents.value[0];
  if (first) select(first.id);
});
// 同页内跳转（例如从「完美伴侣」卡片打开伴侣角色 / 从伴侣角色跳回成员）
watch(() => route.query.id, id => {
  if (id && store.agentById[id] && id !== selectedId.value) select(id);
});
function isInIndustry(a, indId) { return indId ? store.industryAgents(indId).some(x => x.id === a.id) : !!a.industry; }
watch(form, () => { if (form.value) dirty.value = true; }, { deep: true });

onMounted(async () => {
  await store.loadAll();
  const id = route.query.id || route.query.industry && store.industryAgents(route.query.industry)[0]?.id;
  if (id && store.agentById[id]) select(id); else select(store.agents[0]?.id);
});

function select(id) {
  isNew.value = false;
  selectedId.value = id;
  const a = store.agentById[id];
  if (!a) return;
  if (dirty.value && !isNew.value && form.value) { /* 未保存的修改不落盘，切换即丢弃 */ }
  form.value = JSON.parse(JSON.stringify({ ...a, vehicle: a.vehicle || '', sprite: { hair: '#4b3621', skin: '#ffe0c4', outfit: a.color, accent: '#ffffff', hat: 'none', ...(a.sprite || {}) } }));
  testOutput.value = '';
  setTimeout(() => { dirty.value = false; }, 0);
}

function newAgent() {
  isNew.value = true;
  selectedId.value = null;
  form.value = {
    _isNew: true, id: '', name: '', role: '', title: '', avatar: '🤖', color: '#6366f1', vehicle: '',
    persona: '', catchphrase: '', greeting: '', model: store.defaultModel || store.models[0] || 'intern/deepseek-v4.1-flash-1017', temperature: 0.7, maxTokens: 2048,
    tools: ['calc', 'current_time'], mcpServers: [], skills: [], promptTemplate: MCP_PRESET_PROMPT,
    sprite: { hair: '#4b3621', skin: '#ffe0c4', outfit: '#6366f1', accent: '#ffffff', hat: 'none' },
  };
  setTimeout(() => { dirty.value = false; }, 0);
}

function dupAgent() {
  newAgent();
  const src = JSON.parse(JSON.stringify(form.value));
  Object.assign(form.value, src, { _isNew: true, id: '', name: form.value.name + '·副本', role: form.value.role + '-copy' });
  isNew.value = true;
}

async function onIndustryChange(indId) {
  const a = form.value;
  if (!isNew.value) {
    await api.saveAgent({ ...a, oldId: selectedId.value });
    // 从原行业移到新行业
    for (const i of store.industries) {
      if (i.id === indId) { if (!i.memberIds.includes(a.id)) await api.updateIndustry(i.id, { memberIds: [...i.memberIds, a.id], leadAgent: i.leadAgent || a.id }); }
      else if (i.memberIds.includes(a.id)) await api.updateIndustry(i.id, { memberIds: i.memberIds.filter(x => x !== a.id), leadAgent: i.leadAgent === a.id ? (i.memberIds.find(x => x !== a.id) || '') : i.leadAgent });
    }
    await store.loadAll();
  }
}
async function save() {
  if (!form.value.name || !form.value.role) return ElMessage.warning('请填写名称和角色');
  saving.value = true;
  const payload = { ...form.value };
  if (!isNew.value) payload.oldId = selectedId.value;
  try {
    const r = await api.saveAgent(payload);
    if (r.agent.industry) await api.updateIndustry(r.agent.industry, {});
    ElMessage.success('已保存');
    dirty.value = false;
    await store.loadAll();
    select(r.agent.id);
    router.replace({ query: { id: r.agent.id } });
  } catch (e) { ElMessage.error(e.message); }
  finally { saving.value = false; }
}

async function remove() {
  if (isNew.value) { select(store.agents[0]?.id); return; }
  try { await ElMessageBox.confirm(`删除角色「${form.value.name}」？`, '确认', { type: 'warning' }); } catch { return; }
  await api.deleteAgent(selectedId.value);
  ElMessage.success('已删除');
  await store.loadAll();
  select(store.agents[0]?.id);
}

async function runTest() {
  testing.value = true; testOutput.value = '';
  try {
    const r = await api.testAgent({ ...form.value, testInput: testInput.value || undefined });
    testOutput.value = r.text; testProtocol.value = r.protocol;
  } catch (e) { testOutput.value = '❌ ' + e.message; }
  finally { testing.value = false; }
}

function toggleArr(arr, v) {
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1); else arr.push(v);
}

/** 打开当前角色的「完美伴侣」角色 */
function openPartner() {
  const p = form.value?.perfectPartner;
  if (!p) return;
  if (filterInd.value !== (p.industry || '')) { suppressFilterSelect = true; filterInd.value = p.industry || ''; }
  router.push({ path: '/agents', query: { id: p.agentId, industry: p.industry || '' } });
  select(p.agentId);
}
/** 从伴侣角色跳回 TA 对应的成员角色 */
function openMember(agentId) {
  if (!agentId) return;
  if (filterInd.value) { suppressFilterSelect = true; filterInd.value = ''; }
  router.push({ path: '/agents', query: { id: agentId } });
  select(agentId);
}
</script>

<template>
  <div class="agents-layout">
    <aside class="agent-list">
      <div class="al-head">
        <h2>👥 角色</h2>
        <el-button type="primary" size="small" round @click="newAgent">＋ 新建角色</el-button>
      </div>
      <div class="al-filter">
        <span class="flt-chip" :class="{ on: !filterInd }" @click="filterInd = ''">全部</span>
        <span v-for="i in store.industries" :key="i.id" class="flt-chip" :class="{ on: filterInd === i.id }" :style="{ '--c': i.color }" @click="filterInd = i.id">{{ i.icon }} {{ i.name }}</span>
      </div>
      <div v-for="a in filteredAgents" :key="a.id" class="agent-item" :class="{ active: a.id === selectedId && !isNew }" :style="{ '--c': a.color }" @click="select(a.id)">
        <div class="ai-pet"><PetSprite :agent="a" :size="38" /></div>
        <div class="ai-info">
          <div class="ai-name">{{ a.avatar }} {{ a.name }} <span v-if="a.vehicle" class="veh-mini" :title="'座驾：' + a.vehicle">{{ vehicleIcon(a.vehicle) }}</span> <small>{{ a.role }}</small></div>
          <div class="ai-sub">{{ a.model }} · {{ a.tools?.length || 0 }} 工具 · {{ a.mcpServers?.length || 0 }} MCP · {{ a.skills?.length || 0 }} 技能</div>
        </div>
      </div>
    </aside>

    <section v-if="form" class="agent-editor">
      <div class="ed-head">
        <div class="ed-title">{{ isNew ? '新建角色' : '编辑角色' }} <span class="id-tag" v-if="form.id">id: {{ form.id }}</span></div>
        <div>
          <el-button size="small" @click="dupAgent">复制</el-button>
          <el-button size="small" type="danger" plain @click="remove">删除</el-button>
          <el-button size="small" type="primary" :loading="saving" @click="save">保存</el-button>
        </div>
      </div>

      <el-row :gutter="18">
        <!-- 左：小宠物预览 + 基本信息 -->
        <el-col :span="10">
          <div class="card preview-card">
            <div class="preview-pet"><PetSprite :agent="previewAgent" :size="130" /></div>
            <div class="preview-name" :style="{ color: form.color }">{{ form.name || '未命名' }} <small>{{ form.role || '角色' }}</small></div>
            <div class="preview-quote">「{{ form.catchphrase || '口头禅' }}」</div>
            <div class="preview-greet">{{ form.greeting || '招呼语会显示在这里' }}</div>
            <div v-if="form.vehicle" class="preview-vehicle">{{ vehicleIcon(form.vehicle) }} 日常座驾：{{ form.vehicle }}</div>
            <div v-if="form.partnerOf" class="preview-partnerof">💞 我是「{{ form.partnerOf.name }}」的完美伴侣 <a @click="openMember(form.partnerOf.agentId)">查看 TA →</a></div>
          </div>

          <div class="card">
            <div class="card-title">基本信息</div>
            <el-form label-position="top" size="small">
              <el-row :gutter="10">
                <el-col :span="12"><el-form-item label="名字（@ 时使用）"><el-input v-model="form.name" placeholder="如：小产" /></el-form-item></el-col>
                <el-col :span="12"><el-form-item label="角色">
                  <el-input v-model="form.role" placeholder="如：产品经理" />
                </el-form-item></el-col>
              </el-row>
              <el-row :gutter="10" v-if="isNew || true">
                <el-col :span="12"><el-form-item label="英文 id（唯一，留空自动生成）"><el-input v-model="form.id" :disabled="!isNew" placeholder="如：pm" /></el-form-item></el-col>
                <el-col :span="12"><el-form-item label="职位全称"><el-input v-model="form.title" placeholder="如：产品经理 PM" /></el-form-item></el-col>
              </el-row>
              <el-form-item label="头像 Emoji">
                <span v-for="e in AVATARS" :key="e" class="emoji-pick" :class="{ on: form.avatar === e }" @click="form.avatar = e">{{ e }}</span>
                <el-input v-model="form.avatar" style="width:80px;margin-left:8px" />
              </el-form-item>
              <el-form-item label="主题色">
                <span v-for="c in SPRITE_COLORS" :key="c" class="color-dot" :class="{ on: form.color === c }" :style="{ background: c }" @click="form.color = c; form.sprite.outfit = c" />
                <el-color-picker v-model="form.color" size="small" style="margin-left:6px" />
              </el-form-item>
              <el-form-item label="所属行业">
                <el-select v-model="form.industry" clearable placeholder="不指定（通用角色）" @change="onIndustryChange" style="width:100%">
                  <el-option v-for="i in store.industries" :key="i.id" :label="`${i.icon} ${i.name}`" :value="i.id" />
                </el-select>
              </el-form-item>
              <el-form-item label="日常座驾（会写进角色设定并显示在办公室）">
                <el-select v-model="form.vehicle" filterable allow-create default-first-option clearable placeholder="选择或输入：自行车 / 电动车 / 汽车" style="width:100%">
                  <el-option v-for="v in VEHICLES" :key="v.v" :label="v.l" :value="v.v" />
                </el-select>
              </el-form-item>
              <el-form-item label="性格人设"><el-input v-model="form.persona" type="textarea" :rows="2" placeholder="元气满满的规划狂…" /></el-form-item>
              <el-row :gutter="10">
                <el-col :span="12"><el-form-item label="口头禅"><el-input v-model="form.catchphrase" /></el-form-item></el-col>
                <el-col :span="12"><el-form-item label="招呼语"><el-input v-model="form.greeting" /></el-form-item></el-col>
              </el-row>
            </el-form>
          </div>

          <div class="card">
            <div class="card-title">🎨 小宠物外观</div>
            <el-form label-position="top" size="small">
              <el-form-item label="帽子 / 配饰">
                <el-radio-group v-model="form.sprite.hat" size="small">
                  <el-radio-button v-for="h in HATS" :key="h.v" :value="h.v">{{ h.l }}</el-radio-button>
                </el-radio-group>
              </el-form-item>
              <el-row :gutter="14">
                <el-col :span="8"><el-form-item label="头发"><el-color-picker v-model="form.sprite.hair" /></el-form-item></el-col>
                <el-col :span="8"><el-form-item label="肤色"><el-color-picker v-model="form.sprite.skin" /></el-form-item></el-col>
                <el-col :span="8"><el-form-item label="衣服"><el-color-picker v-model="form.sprite.outfit" @change="form.color = form.sprite.outfit" /></el-form-item></el-col>
              </el-row>
            </el-form>
          </div>
        </el-col>

        <!-- 右：模型 + 工具 + MCP + 提示词 -->
        <el-col :span="14">
          <div v-if="form.perfectPartner" class="card pp-card">
            <div class="card-title">💞 完美伴侣 <small class="sub">（按 TA 的性格与爱好定制）</small>
              <el-button size="small" type="primary" plain style="float:right" @click="openPartner">打开伴侣角色 →</el-button>
            </div>
            <div class="pp-head">
              <div class="pp-ava">{{ form.perfectPartner.avatar }}</div>
              <div class="pp-main">
                <div class="pp-name">{{ form.perfectPartner.name }}
                  <small>{{ form.perfectPartner.gender }} · {{ typeof form.perfectPartner.age === 'number' ? form.perfectPartner.age + '岁' : form.perfectPartner.age }} · {{ form.perfectPartner.city }} · {{ form.perfectPartner.occupation }}</small>
                </div>
                <div class="pp-tagline">「{{ form.perfectPartner.tagline }}」</div>
                <div class="pp-tags"><span v-for="t in form.perfectPartner.tags || []" :key="t" class="pp-tag">{{ t }}</span></div>
              </div>
            </div>
            <div class="pp-grid">
              <div class="pp-item"><b>性格</b><span>{{ form.perfectPartner.personality }}</span></div>
              <div class="pp-item"><b>爱好</b><span>{{ (form.perfectPartner.hobbies || []).join('、') }}</span></div>
              <div class="pp-item"><b>相处模式</b><span>{{ form.perfectPartner.howTheyGetAlong }}</span></div>
              <div class="pp-item"><b>为什么是 TA</b><ul class="pp-list"><li v-for="r in form.perfectPartner.matchReasons || []" :key="r">{{ r }}</li></ul></div>
              <div class="pp-item"><b>说话风格</b><span>{{ form.perfectPartner.speechStyle }}（口头禅：{{ form.perfectPartner.catchphrase }}）</span></div>
              <div class="pp-item"><b>雷区</b><span>{{ (form.perfectPartner.taboos || []).join('；') }}</span></div>
              <div v-if="form.perfectPartner.note" class="pp-note">📝 {{ form.perfectPartner.note }}</div>
            </div>
          </div>

          <div class="card">
            <div class="card-title">🧠 模型参数</div>
            <el-form label-position="top" size="small">
              <el-row :gutter="12">
                <el-col :span="12">
                  <el-form-item label="模型">
                    <el-select v-model="form.model" filterable allow-create default-first-option style="width:100%">
                      <el-option-group v-if="freeModelOptions.length" label="Claude Code 免费模型 · 书生 / 云知声 / 七牛">
                        <el-option v-for="m in freeModelOptions" :key="'free-' + m" :label="m + (store.ccModels.includes(m) ? ' ★' : '')" :value="m" />
                      </el-option-group>
                      <el-option-group v-if="localModelOptions.length" label="本地兜底 · 免费模型都不可用时自动回落">
                        <el-option v-for="m in localModelOptions" :key="'local-' + m" :label="m + '（本地兜底）'" :value="m" />
                      </el-option-group>
                      <el-option-group v-if="extraModelOptions.length" label="其它（Claude Code 配置 / 网关）">
                        <el-option v-for="m in extraModelOptions" :key="'x-' + m" :label="m" :value="m" />
                      </el-option-group>
                    </el-select>
                    <div v-if="store.fallbackChain.length" class="sub" style="margin-top:4px;line-height:1.5">
                      ⚡ 模型限流/报错/空响应时自动回退：{{ store.fallbackChain.join(' → ') }}
                    </div>
                  </el-form-item>
                </el-col>
                <el-col :span="6"><el-form-item label="温度"><el-input-number v-model="form.temperature" :min="0" :max="1.5" :step="0.1" style="width:100%" /></el-form-item></el-col>
                <el-col :span="6"><el-form-item label="最大输出"><el-input-number v-model="form.maxTokens" :min="128" :max="8192" :step="256" style="width:100%" /></el-form-item></el-col>
              </el-row>
            </el-form>
          </div>

          <div class="card">
            <div class="card-title">🧰 内置工具 <small class="sub">（勾选后该角色可以调用）</small></div>
            <div class="tool-grid">
              <div v-for="t in BUILTIN_TOOLS" :key="t.name" class="tool-chip" :class="{ on: form.tools?.includes(t.name) }" @click="toggleArr(form.tools, t.name)">
                {{ form.tools?.includes(t.name) ? '✅' : '⬜' }} {{ t.label }} <code>{{ t.name }}</code>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-title">🧩 技能 <small class="sub">（SKILL.md 全文会注入该角色系统提示词；在项目根目录 npx skills add &lt;仓库&gt; 安装新技能后刷新）</small></div>
            <div v-for="s in store.skills" :key="s.id" class="skill-row" :class="{ on: form.skills?.includes(s.id) }">
              <div class="skill-main" @click="toggleArr(form.skills, s.id)">
                <div class="skill-name">{{ form.skills?.includes(s.id) ? '✅' : '⬜' }} <b>{{ s.name }}</b> <code>{{ s.id }}</code> <small v-if="s.source">· {{ s.source }}</small></div>
                <div class="skill-desc">{{ s.description }}</div>
              </div>
              <div class="skill-ops">
                <el-button size="small" @click="openSkill(s.id)">预览</el-button>
                <el-button size="small" :loading="applyingSkill === s.id" @click="applySkillAll(s.id, true)">全部启用</el-button>
                <el-button size="small" :loading="applyingSkill === s.id" @click="applySkillAll(s.id, false)">全部停用</el-button>
              </div>
            </div>
            <div v-if="!store.skills.length" class="sub">还没有安装技能：在项目根目录运行 <code>npx skills add &lt;GitHub 仓库&gt;</code> 后刷新页面</div>
          </div>

          <div class="card">
            <div class="card-title">🔌 MCP 服务器 <small class="sub">（在「MCP 工具」页管理）</small></div>
            <div class="tool-grid">
              <div v-for="(s, key) in mcpServers" :key="key" class="tool-chip mcp" :class="{ on: form.mcpServers?.includes(key), off: !s.enabled }"
                   @click="s.enabled && toggleArr(form.mcpServers, key)">
                {{ form.mcpServers?.includes(key) ? '✅' : '⬜' }} {{ s.name }} <code>{{ key }}</code>
                <span v-if="!s.enabled" class="disabled-tag">未启用</span>
              </div>
              <div v-if="!Object.keys(mcpServers).length" class="sub">还没有配置 MCP 服务器</div>
            </div>
            <div class="sub" v-if="form.mcpServers?.length">已提供工具：{{ form.mcpServers.flatMap(k => mcpServers[k]?.tools || []).join(' / ') || '（外部 MCP 首次调用时拉取）' }}</div>
          </div>

          <div class="card">
            <div class="card-title">📜 角色提示词（系统提示词）
              <small class="sub">可用变量：{name} {role} {title} {persona} {catchphrase}</small>
            </div>
            <el-input v-model="form.promptTemplate" type="textarea" :rows="11" class="prompt-area" placeholder="你叫{name}，是团队里的{title}……" />
            <div class="prompt-actions">
              <el-button size="small" @click="form.promptTemplate = MCP_PRESET_PROMPT">套用模板</el-button>
              <el-button size="small" type="primary" :loading="testing" @click="runTest">▶ 试跑一句</el-button>
              <el-input v-model="testInput" size="small" placeholder="可选：测试输入（默认让角色自我介绍）" style="width:240px" />
            </div>
            <div v-if="testOutput" class="test-out">
              <div class="to-head">试跑结果 <small>协议：{{ testProtocol }}</small></div>
              <div class="to-body">{{ testOutput }}</div>
            </div>
          </div>
        </el-col>
      </el-row>
    </section>

    <el-dialog v-model="skillDialog" :title="'技能：' + (skillDetail?.name || '')" width="760px" top="5vh">
      <div v-if="skillDetail" class="skill-view">
        <div class="sub skill-meta">{{ skillDetail.description }}<br v-if="skillDetail.description" />来源：{{ skillDetail.source || '本地' }} · 版本：{{ skillDetail.version || '-' }} · {{ skillDetail.chars }} 字 · {{ skillDetail.path }}</div>
        <pre class="skill-md">{{ skillDetail.content }}</pre>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.agents-layout { display: grid; grid-template-columns: 260px 1fr; height: 100%; }
.agent-list { background: #fffaf2; border-right: 1px solid #f0e2cc; overflow-y: auto; padding: 12px 10px; }
.al-head { display: flex; justify-content: space-between; align-items: center; padding: 0 4px 10px; }
.al-head h2 { margin: 0; font-size: 16px; color: #6b4423; }
.al-filter { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 2px 10px; }
.flt-chip { font-size: 11.5px; padding: 2px 8px; border-radius: 999px; background: #fff; border: 1.5px solid #f0e2cc; color: #8b7458; cursor: pointer; white-space: nowrap; }
.flt-chip.on { border-color: var(--c, #f08a24); background: color-mix(in srgb, var(--c, #f08a24) 14%, #fff); color: #4b3320; font-weight: 700; }
.agent-item { display: flex; gap: 8px; align-items: center; padding: 8px; border-radius: 12px; cursor: pointer; border: 1.5px solid transparent; margin-bottom: 6px; background: #fff; }
.agent-item:hover { border-color: #f6c98e; }
.agent-item.active { border-color: var(--c); background: color-mix(in srgb, var(--c) 8%, #fff); }
.ai-pet { flex-shrink: 0; }
.ai-name { font-weight: 700; font-size: 13px; color: #4b3320; }
.ai-name small { font-weight: 400; color: #9a8468; }
.ai-sub { font-size: 11px; color: #a08c72; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.agent-editor { overflow-y: auto; padding: 14px 20px 30px; background: #fdf6ea; }
.ed-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.ed-title { font-size: 18px; font-weight: 800; color: #5b3a1a; }
.id-tag { font-size: 12px; font-weight: 400; color: #a08c72; margin-left: 8px; font-family: monospace; }
.card { background: #fff; border: 1px solid #f0e2cc; border-radius: 14px; padding: 14px 16px; margin-bottom: 14px; box-shadow: 0 2px 0 #f3e6d2; }
.card-title { font-weight: 700; color: #6b4423; margin-bottom: 10px; font-size: 14px; }
.sub { font-weight: 400; font-size: 12px; color: #a08c72; }
.preview-card { text-align: center; padding: 18px; background: linear-gradient(#fff6e8, #fff); }
.preview-pet { display: flex; justify-content: center; margin-bottom: 6px; }
.preview-name { font-size: 20px; font-weight: 800; }
.preview-name small { font-size: 13px; color: #9a8468; font-weight: 400; }
.preview-quote { color: #b0895a; font-size: 13px; margin: 4px 0; }
.preview-greet { font-size: 12px; color: #8b7458; background: #fff8ec; border-radius: 10px; padding: 6px 10px; margin-top: 6px; }
.preview-vehicle { font-size: 12px; color: #3f6212; background: #f1fbe6; border: 1px dashed #b7dd8f; border-radius: 10px; padding: 5px 10px; margin-top: 6px; }
.veh-mini { font-size: 12px; }
.preview-partnerof { font-size: 12px; color: #9d3c5a; background: #fff1f5; border: 1px dashed #f8b4c8; border-radius: 10px; padding: 6px 10px; margin-top: 6px; }
.preview-partnerof a { color: #ec4899; font-weight: 700; cursor: pointer; margin-left: 4px; }
.pp-card { border-color: #f8c6d6; background: linear-gradient(135deg, #fff5f8, #fff); box-shadow: 0 2px 0 #f8dde6; }
.pp-card .card-title { color: #9d3c5a; }
.pp-head { display: flex; gap: 12px; align-items: center; margin-bottom: 10px; }
.pp-ava { width: 54px; height: 54px; border-radius: 50%; background: #ffe4ec; border: 2px solid #f9a8c4; display: flex; align-items: center; justify-content: center; font-size: 30px; flex-shrink: 0; }
.pp-main { min-width: 0; }
.pp-name { font-size: 17px; font-weight: 800; color: #7a2c46; }
.pp-name small { font-size: 12px; font-weight: 400; color: #a06078; margin-left: 6px; }
.pp-tagline { font-size: 13px; color: #b4426a; margin: 3px 0 5px; }
.pp-tags { display: flex; flex-wrap: wrap; gap: 5px; }
.pp-tag { font-size: 11.5px; padding: 1px 8px; border-radius: 999px; background: #ffe4ec; color: #9d3c5a; border: 1px solid #f8b4c8; }
.pp-grid { display: flex; flex-direction: column; gap: 7px; }
.pp-item { display: flex; gap: 8px; font-size: 12.5px; line-height: 1.65; color: #5b3a1a; background: #fffafc; border: 1px solid #fbe0e8; border-radius: 10px; padding: 7px 10px; }
.pp-item b { flex-shrink: 0; width: 70px; color: #b4426a; }
.pp-list { margin: 0; padding-left: 16px; }
.pp-list li { margin: 0; }
.pp-note { font-size: 12px; color: #9a8468; background: #fff8ec; border-radius: 8px; padding: 6px 9px; }
.emoji-pick { display: inline-block; font-size: 18px; padding: 2px 4px; border-radius: 8px; cursor: pointer; border: 1.5px solid transparent; }
.emoji-pick.on { border-color: #ffb76b; background: #fff3e0; }
.color-dot { display: inline-block; width: 22px; height: 22px; border-radius: 50%; margin-right: 6px; cursor: pointer; border: 2px solid #fff; box-shadow: 0 0 0 1px #e6d3b8; vertical-align: middle; }
.color-dot.on { box-shadow: 0 0 0 2px #ff9f43; }
.tool-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px; }
.tool-chip { font-size: 13px; padding: 7px 10px; border-radius: 10px; border: 1.5px solid #eeddc5; cursor: pointer; background: #fffaf2; color: #7c6448; user-select: none; transition: .12s; }
.tool-chip:hover { border-color: #ffb76b; }
.tool-chip.on { background: #fff3e0; border-color: #ffb76b; color: #7a3e00; font-weight: 600; }
.tool-chip.off { opacity: .5; cursor: not-allowed; }
.tool-chip code { font-size: 11px; color: #b0895a; margin-left: 4px; }
.disabled-tag { font-size: 10px; background: #fee2e2; color: #b91c1c; padding: 0 5px; border-radius: 4px; margin-left: 4px; }
.skill-row { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 8px 10px; border: 1.5px solid #eeddc5; border-radius: 10px; background: #fffaf2; margin-bottom: 8px; }
.skill-row.on { background: #fff3e0; border-color: #ffb76b; }
.skill-main { cursor: pointer; min-width: 0; flex: 1; user-select: none; }
.skill-name { font-size: 13px; color: #5b3a1a; }
.skill-name code { font-size: 11px; color: #b0895a; margin-left: 4px; }
.skill-name small { font-weight: 400; color: #a08c72; }
.skill-desc { font-size: 12px; color: #8b7458; margin-top: 3px; line-height: 1.5; }
.skill-ops { display: flex; gap: 4px; flex-shrink: 0; }
.skill-meta { margin-bottom: 10px; line-height: 1.6; }
.skill-md { white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, 'Cascadia Code', Consolas, monospace; font-size: 12.5px; line-height: 1.7; background: #fffcf7; border: 1px solid #f0e2cc; border-radius: 10px; padding: 12px 14px; max-height: 62vh; overflow-y: auto; margin: 0; color: #4b3320; }
.prompt-area :deep(textarea) { font-family: ui-monospace, 'Cascadia Code', Consolas, monospace; font-size: 13px; line-height: 1.7; background: #fffcf7; }
.prompt-actions { display: flex; gap: 8px; align-items: center; margin-top: 10px; flex-wrap: wrap; }
.test-out { margin-top: 10px; border-radius: 12px; overflow: hidden; border: 1px solid #d9f0e0; }
.to-head { background: #ecfdf3; padding: 6px 12px; font-size: 12px; color: #166534; font-weight: 600; }
.to-body { background: #f8fffa; padding: 10px 12px; font-size: 13px; white-space: pre-wrap; max-height: 240px; overflow-y: auto; color: #1f2937; }
@media (max-width: 1000px) { .agents-layout { grid-template-columns: 0 1fr; } .agent-list { display: none; } }
</style>
