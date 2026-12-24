<script setup>
import { ref, reactive, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api';
import { useAppStore } from '../store';
import PetSprite from '../components/PetSprite.vue';

const store = useAppStore();
const router = useRouter();

const currentId = ref(null);
const form = ref(null);
const kb = ref('');
const kbDirty = ref(false);
const testing = reactive({});   // agentId -> 状态
const testOut = reactive({});   // agentId -> 试跑结果
const newAgent = reactive({ open: false, name: '', role: '', avatar: '🧰', color: '#6366f1' });
const newInd = reactive({ open: false, name: '', icon: '🏭', description: '' });
const ICONS = ['🏗️', '🏭', '🍜', '💡', '🏥', '🏦', '🛒', '📦', '🚚', '🏨', '⚖️', '🎓', '🌾', '⛏️', '🔋', '🚗', '🏢', '🌏'];

onMounted(async () => {
  await store.loadAll();
  select(store.industries[0]?.id);
});

const members = computed(() => (form.value?.memberIds || []).map(id => store.agentById[id]).filter(Boolean));
const others = computed(() => store.agents.filter(a => form.value && !form.value.memberIds.includes(a.id)));

async function select(id) {
  if (!id) return;
  if (kbDirty.value) { kbDirty.value = false; }
  currentId.value = id;
  const ind = store.industryById[id];
  form.value = JSON.parse(JSON.stringify(ind));
  try { kb.value = (await api.industryKb(id)).content || ''; } catch { kb.value = ''; }
  kbDirty.value = false;
}

async function save() {
  const f = form.value;
  if (!f.name) return ElMessage.warning('请填写行业名称');
  try {
    const r = await api.updateIndustry(f.id, { name: f.name, icon: f.icon, color: f.color, description: f.description, memberIds: f.memberIds, leadAgent: f.leadAgent, prompts: f.prompts });
    await store.loadAll();
    ElMessage.success('已保存');
    form.value = JSON.parse(JSON.stringify(r.industry));
  } catch (e) { ElMessage.error(e.message); }
}
async function saveKb() {
  try { await api.saveIndustryKb(currentId.value, kb.value); kbDirty.value = false; ElMessage.success('行业知识库已保存'); } catch (e) { ElMessage.error(e.message); }
}

function startChat() {
  router.push({ path: '/', query: { industry: currentId.value } });
}
function openAgent(a) {
  router.push({ path: '/agents', query: { id: a.id, industry: currentId.value } });
}
function openPartner(a) {
  const p = a?.perfectPartner;
  if (!p) return;
  router.push({ path: '/agents', query: { id: p.agentId, industry: p.industry || '' } });
}
function vehicleIcon(v) {
  if (!v) return '';
  if (v === '自行车') return '🚲';
  if (v === '电动车') return '🛵';
  if (v === '汽车') return '🚗';
  return '🚗';
}

function removeMember(a) {
  form.value.memberIds = form.value.memberIds.filter(x => x !== a.id);
  if (form.value.leadAgent === a.id) form.value.leadAgent = form.value.memberIds[0] || '';
  kbDirty.value = false;
  const g = form.value;
  api.updateIndustry(g.id, { memberIds: form.value.memberIds, leadAgent: form.value.leadAgent }).then(() => store.loadAll());
}
function addMember(a) {
  if (!form.value.memberIds.includes(a.id)) form.value.memberIds.push(a.id);
  if (!form.value.leadAgent) form.value.leadAgent = a.id;
  api.updateIndustry(form.value.id, { memberIds: form.value.memberIds, leadAgent: form.value.leadAgent }).then(() => store.loadAll());
}
function addPrompt() { form.value.prompts = [...(form.value.prompts || []), '']; }

async function createAgent() {
  if (!newAgent.name || !newAgent.role) return ElMessage.warning('请填写名字和角色');
  try {
    const r = await api.saveAgent({ _isNew: true, ...newAgent, industry: currentId.value });
    await store.loadAll();
    form.value = JSON.parse(JSON.stringify(store.industryById[currentId.value]));
    newAgent.open = false; Object.assign(newAgent, { name: '', role: '', avatar: '🧰', color: '#6366f1' });
    ElMessage.success('已创建，可点击「编辑」完善提示词');
    openAgent(r.agent);
  } catch (e) { ElMessage.error(e.message); }
}

async function createIndustry() {
  if (!newInd.name) return ElMessage.warning('请填写行业名称');
  try {
    const r = await api.createIndustry({ name: newInd.name, icon: newInd.icon, description: newInd.description });
    newInd.open = false; Object.assign(newInd, { name: '', icon: '🏭', description: '' });
    await store.loadAll(); select(r.industry.id);
  } catch (e) { ElMessage.error(e.message); }
}
async function removeIndustry() {
  try { await ElMessageBox.confirm(`删除行业「${form.value.name}」？（角色不会被删除）`, '确认', { type: 'warning' }); } catch { return; }
  await api.deleteIndustry(currentId.value);
  await store.loadAll(); select(store.industries[0]?.id);
}

async function testAgent(a) {
  testing[a.id] = true; testOut[a.id] = '';
  try {
    const r = await api.testAgent({ ...a, testInput: `我是${form.value.name}行业的新人，请用一句话介绍你能帮我做什么` });
    testOut[a.id] = r.text;
  } catch (e) { testOut[a.id] = '❌ ' + e.message.split('\n')[0]; }
  finally { testing[a.id] = false; }
}
</script>

<template>
  <div class="ind-layout">
    <aside class="ind-list">
      <div class="il-head">
        <h2>🌏 行业</h2>
        <el-button type="primary" size="small" round @click="newInd.open = true">＋ 新行业</el-button>
      </div>
      <div v-for="i in store.industries" :key="i.id" class="ind-item" :class="{ active: i.id === currentId }" :style="{ '--c': i.color }" @click="select(i.id)">
        <span class="ind-icon">{{ i.icon }}</span>
        <div class="ind-info">
          <div class="ind-name">{{ i.name }}</div>
          <div class="ind-sub">{{ i.memberIds?.length || 0 }} 位成员</div>
        </div>
      </div>
      <div class="il-tip">每个行业是一套独立的团队：成员角色、主导角色、行业知识库、快捷提问都按行业分开。</div>
    </aside>

    <section v-if="form" class="ind-main">
      <div class="im-head" :style="{ '--c': form.color }">
        <div class="im-title">
          <span class="im-icon">{{ form.icon }}</span>
          <div>
            <div class="im-name">{{ form.name }} <code>{{ form.id }}</code></div>
            <div class="im-desc">{{ form.description }}</div>
          </div>
        </div>
        <div class="im-actions">
          <el-button type="primary" round @click="startChat">💬 进入该行业办公室</el-button>
          <el-button size="small" @click="save">💾 保存</el-button>
          <el-button size="small" type="danger" plain @click="removeIndustry">删除</el-button>
        </div>
      </div>

      <div class="ind-grid">
        <div class="col">
          <div class="card">
            <div class="card-title">基本信息</div>
            <el-form label-position="top" size="small">
              <el-row :gutter="12">
                <el-col :span="8"><el-form-item label="名称"><el-input v-model="form.name" /></el-form-item></el-col>
                <el-col :span="4"><el-form-item label="图标"><el-input v-model="form.icon" /></el-form-item></el-col>
                <el-col :span="4"><el-form-item label="主题色"><el-color-picker v-model="form.color" /></el-form-item></el-col>
                <el-col :span="8"><el-form-item label="主导角色">
                  <el-select v-model="form.leadAgent" style="width:100%">
                    <el-option v-for="a in members" :key="a.id" :label="`${a.name} · ${a.role}`" :value="a.id" />
                  </el-select>
                </el-form-item></el-col>
              </el-row>
              <el-form-item label="行业说明（会注入到成员的角色上下文）"><el-input v-model="form.description" /></el-form-item>
              <el-form-item label="图标">
                <span v-for="e in ICONS" :key="e" class="emo-pick" :class="{ on: form.icon === e }" @click="form.icon = e">{{ e }}</span>
              </el-form-item>
            </el-form>
          </div>

          <div class="card">
            <div class="card-title">👥 成员角色 <small class="sub">{{ members.length }} 位</small>
              <el-button size="small" type="primary" plain style="float:right" @click="newAgent.open = true">＋ 新建成员</el-button>
            </div>
            <div class="member-grid">
              <div v-for="a in members" :key="a.id" class="m-card" :style="{ '--c': a.color }">
                <div class="m-top" @click="openAgent(a)">
                  <PetSprite :agent="a" :size="54" />
                  <div class="m-info">
                    <div class="m-name">{{ a.name }} <small>{{ a.role }}</small> <span v-if="a.vehicle" class="m-veh" :title="'座驾：' + a.vehicle">{{ vehicleIcon(a.vehicle) }} {{ a.vehicle }}</span></div>
                    <div class="m-quote">「{{ a.catchphrase }}」</div>
                  </div>
                  <el-tag v-if="a.id === form.leadAgent" size="small" type="warning" effect="dark" round>主导</el-tag>
                </div>
                <div v-if="a.perfectPartner" class="m-partner" @click.stop="openPartner(a)" :title="'点击查看 ' + a.perfectPartner.name + ' 的伴侣角色配置'">
                  <span class="mp-ava">{{ a.perfectPartner.avatar }}</span>
                  <span class="mp-text">💞 完美伴侣 <b>{{ a.perfectPartner.name }}</b> · {{ a.perfectPartner.tagline }}</span>
                  <span class="mp-arrow">→</span>
                </div>
                <div class="m-btns">
                  <el-button size="small" text @click="openAgent(a)">编辑</el-button>
                  <el-button size="small" text :loading="testing[a.id]" @click="testAgent(a)">试跑</el-button>
                  <el-button size="small" text type="danger" @click="removeMember(a)">移出</el-button>
                </div>
                <div v-if="testOut[a.id]" class="m-test">{{ testOut[a.id] }}</div>
              </div>
            </div>
            <div v-if="others.length" class="add-row">
              <span class="sub">添加已有角色：</span>
              <el-button v-for="a in others" :key="a.id" size="small" round @click="addMember(a)">＋ {{ a.avatar }} {{ a.name }}（{{ a.role }}）</el-button>
            </div>
          </div>
        </div>

        <div class="col">
          <div class="card">
            <div class="card-title">💬 快捷提问（办公室首页展示）</div>
            <div v-for="(q, i) in form.prompts || []" :key="i" class="prompt-row">
              <el-input v-model="form.prompts[i]" size="small" placeholder="例如：@铁柱 帮我排一份进度计划" />
              <el-button size="small" text type="danger" @click="form.prompts.splice(i, 1)">✕</el-button>
            </div>
            <el-button size="small" text type="primary" @click="addPrompt">＋ 添加一条</el-button>
          </div>

          <div class="card">
            <div class="card-title">📚 行业知识库 <small class="sub">仅注入该行业角色（每个行业独立）</small></div>
            <el-input v-model="kb" type="textarea" :rows="18" class="kb-area" @input="kbDirty = true" placeholder="行业规范、术语、指标公式、常见流程…" />
            <div style="margin-top:8px; display:flex; gap:8px; align-items:center">
              <el-button size="small" type="primary" @click="saveKb">💾 保存知识库</el-button>
              <span class="sub" v-if="kbDirty">有未保存的修改</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <el-dialog v-model="newAgent.open" title="新建成员角色" width="420px">
      <el-form label-position="top" size="small">
        <el-form-item label="名字（@ 时使用）"><el-input v-model="newAgent.name" placeholder="如：铁柱" /></el-form-item>
        <el-form-item label="角色"><el-input v-model="newAgent.role" placeholder="如：施工项目经理" /></el-form-item>
        <el-form-item label="头像"><el-input v-model="newAgent.avatar" style="width:90px" /></el-form-item>
        <el-form-item label="主题色"><el-color-picker v-model="newAgent.color" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="newAgent.open = false">取消</el-button><el-button type="primary" @click="createAgent">创建并编辑</el-button></template>
    </el-dialog>
    <el-dialog v-model="newInd.open" title="新建行业" width="420px">
      <el-form label-position="top" size="small">
        <el-form-item label="行业名称"><el-input v-model="newInd.name" placeholder="如：医疗健康" /></el-form-item>
        <el-form-item label="图标"><el-input v-model="newInd.icon" style="width:90px" /></el-form-item>
        <el-form-item label="说明"><el-input v-model="newInd.description" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="newInd.open = false">取消</el-button><el-button type="primary" @click="createIndustry">创建</el-button></template>
    </el-dialog>
  </div>
</template>

<style scoped>
.ind-layout { display: grid; grid-template-columns: 230px 1fr; height: 100%; }
.ind-list { background: #fffaf2; border-right: 1px solid #f0e2cc; overflow-y: auto; padding: 12px 10px; }
.il-head { display: flex; justify-content: space-between; align-items: center; padding: 0 4px 10px; }
.il-head h2 { margin: 0; font-size: 16px; color: #6b4423; }
.ind-item { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 12px; cursor: pointer; border: 1.5px solid transparent; margin-bottom: 6px; background: #fff; }
.ind-item:hover { border-color: #f6c98e; }
.ind-item.active { border-color: var(--c); background: color-mix(in srgb, var(--c) 10%, #fff); box-shadow: 0 2px 0 #f3d9b8; }
.ind-icon { font-size: 26px; }
.ind-name { font-weight: 700; font-size: 14px; color: #4b3320; }
.ind-sub { font-size: 11px; color: #a08c72; }
.il-tip { font-size: 11.5px; color: #b09a7e; line-height: 1.7; margin-top: 12px; padding: 0 4px; }

.ind-main { overflow-y: auto; padding: 16px 22px 40px; background: #fdf6ea; }
.im-head { display: flex; justify-content: space-between; align-items: center; gap: 16px; background: linear-gradient(120deg, color-mix(in srgb, var(--c) 18%, #fff), #fff); border: 2px solid color-mix(in srgb, var(--c) 40%, #f0e2cc); border-radius: 18px; padding: 16px 20px; margin-bottom: 16px; box-shadow: 0 3px 0 #f3e6d2; }
.im-title { display: flex; gap: 14px; align-items: center; }
.im-icon { font-size: 48px; }
.im-name { font-size: 22px; font-weight: 800; color: #4b3320; }
.im-name code { font-size: 12px; font-weight: 400; color: #a08c72; margin-left: 6px; }
.im-desc { font-size: 13px; color: #7c6448; margin-top: 2px; }
.im-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.ind-grid { display: grid; grid-template-columns: 1.15fr 1fr; gap: 16px; align-items: start; }
.card { background: #fff; border: 1px solid #f0e2cc; border-radius: 14px; padding: 14px 16px; margin-bottom: 14px; box-shadow: 0 2px 0 #f3e6d2; }
.card-title { font-weight: 700; color: #6b4423; margin-bottom: 10px; font-size: 14px; display: flex; align-items: center; gap: 6px; }
.card-title .sub, .sub { font-weight: 400; font-size: 12px; color: #a08c72; }
.emo-pick { display: inline-block; font-size: 20px; padding: 2px 4px; border-radius: 8px; cursor: pointer; border: 1.5px solid transparent; }
.emo-pick.on { border-color: #ffb76b; background: #fff3e0; }
.member-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; }
.m-card { border: 1.5px solid #f0e2cc; border-left: 5px solid var(--c); border-radius: 12px; padding: 10px 12px; background: #fffdf9; }
.m-top { display: flex; align-items: center; gap: 8px; cursor: pointer; }
.m-info { flex: 1; min-width: 0; }
.m-name { font-weight: 700; color: #4b3320; font-size: 14px; }
.m-name small { font-weight: 400; color: #9a8468; }
.m-veh { font-size: 11.5px; font-weight: 500; color: #3f6212; background: #f1fbe6; border: 1px solid #cbe8ac; border-radius: 999px; padding: 0 6px; margin-left: 4px; white-space: nowrap; }
.m-quote { font-size: 12px; color: #9a8468; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.m-partner { display: flex; align-items: center; gap: 6px; margin-top: 7px; padding: 5px 8px; border-radius: 9px; background: #fff1f5; border: 1px dashed #f8b4c8; cursor: pointer; font-size: 12px; color: #9d3c5a; }
.m-partner:hover { background: #ffe6ee; border-color: #f472b6; }
.m-partner .mp-ava { font-size: 16px; line-height: 1; }
.m-partner .mp-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.m-partner .mp-arrow { color: #f472b6; font-weight: 700; }
.m-btns { display: flex; justify-content: flex-end; }
.m-test { margin-top: 4px; font-size: 12px; color: #166534; background: #f0fdf4; border-radius: 8px; padding: 6px 8px; max-height: 110px; overflow-y: auto; white-space: pre-wrap; }
.add-row { margin-top: 12px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.prompt-row { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; }
.kb-area :deep(textarea) { font-family: ui-monospace, Consolas, monospace; font-size: 13px; line-height: 1.7; background: #fffcf7; }
@media (max-width: 1200px) { .ind-grid { grid-template-columns: 1fr; } }
</style>
