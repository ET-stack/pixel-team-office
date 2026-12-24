<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api';
import { renderMarkdown } from '../api/markdown';

const tab = ref('kb');
const kb = ref('');
const kbLoaded = ref(false);
const preview = ref(false);
const policy = ref('');
const policyPreview = ref(false);
const policyLoaded = ref(false);
const notes = ref([]);
const files = ref([]);
const fileContent = ref('');
const currentFile = ref('');
const fileDirty = ref(false);
let timer = null;

onMounted(async () => {
  try { kb.value = (await api.kb()).content; kbLoaded.value = true; } catch {}
  try { policy.value = (await api.communicationPolicy()).content; policyLoaded.value = true; } catch {}
  await loadNotes(); await loadFiles();
});
onBeforeUnmount(() => { clearTimeout(timer); clearTimeout(policyTimer); });

let policyTimer = null;
async function savePolicy() {
  clearTimeout(policyTimer);
  try { await api.saveCommunicationPolicy(policy.value); ElMessage.success('全局交流规范已保存，新消息将自动注入所有角色'); } catch (e) { ElMessage.error(e.message); }
}
function onPolicyInput() { clearTimeout(policyTimer); policyTimer = setTimeout(savePolicy, 1500); }

async function loadNotes() { notes.value = (await api.notes()).notes.reverse(); }
async function loadFiles() { files.value = (await api.sandbox()).files; }
async function saveKb() {
  clearTimeout(timer);
  try { await api.saveKb(kb.value); ElMessage.success('知识库已保存，新消息将自动引用'); } catch (e) { ElMessage.error(e.message); }
}
function onKbInput() {
  clearTimeout(timer);
  timer = setTimeout(saveKb, 1500);
}
async function openFile(p) {
  const r = await api.sandboxFile(p);
  currentFile.value = p; fileContent.value = r.content; fileDirty.value = false;
}
function onFileInput() { fileDirty.value = true; }
function saveFile() {
  currentFile.value = ''; fileContent.value = ''; fileDirty.value = false;
  ElMessage.info('沙盒文件为角色工具写入的备份，前端仅支持查看');
}
function kb2(n) { return n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KB'; }
</script>

<template>
  <div class="kb-page">
    <el-tabs v-model="tab" class="kb-tabs">
      <el-tab-pane label="📚 知识库" name="kb">
        <div class="hint">知识库内容会自动拼接进每个角色的系统提示词，也可以通过 <code>search_kb</code> 工具被检索。</div>
        <div class="toolbar">
          <el-button size="small" type="primary" @click="saveKb" :disabled="!kbLoaded">💾 保存</el-button>
          <el-button size="small" @click="preview = !preview">{{ preview ? '编辑' : '预览' }}</el-button>
        </div>
        <div v-if="preview" class="kb-preview md" v-html="renderMarkdown(kb)" />
        <el-input v-else v-model="kb" type="textarea" :rows="24" class="kb-editor" placeholder="在这里写团队共享的知识…" @input="onKbInput" />
      </el-tab-pane>

      <el-tab-pane label="🗣️ 交流规范" name="policy">
        <div class="hint">全局 Communication Policy：所有角色共享的交流规则、反套话、事实约束，自动注入每个角色的系统提示词（与知识库分开，知识库是业务内容，这里是说话规则）。</div>
        <div class="toolbar">
          <el-button size="small" type="primary" @click="savePolicy" :disabled="!policyLoaded">💾 保存</el-button>
          <el-button size="small" @click="policyPreview = !policyPreview">{{ policyPreview ? '编辑' : '预览' }}</el-button>
        </div>
        <div v-if="policyPreview" class="kb-preview md" v-html="renderMarkdown(policy)" />
        <el-input v-else v-model="policy" type="textarea" :rows="24" class="kb-editor" placeholder="在这里写所有角色共享的交流规范…" @input="onPolicyInput" />
      </el-tab-pane>

      <el-tab-pane label="📝 团队白板" name="notes">
        <div class="hint">角色通过 <code>notes_add</code>（白板 MCP）或 <code>write_note</code> 记录的便签会出现在这里。</div>
        <div class="toolbar"><el-button size="small" @click="loadNotes">🔄 刷新</el-button></div>
        <div v-if="!notes.length" class="empty">白板还是空的～ 让角色记点东西吧</div>
        <div v-for="(n, i) in notes" :key="i" class="note-card">
          <div class="nc-head"><b>{{ n.from }}</b><span>{{ new Date(n.at).toLocaleString() }}</span></div>
          <div class="nc-body">{{ n.text }}</div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="📁 沙盒文件" name="files">
        <div class="hint">开发/架构角色通过内置工具读写的工作目录（data/sandbox），用于产出 PRD、设计稿、代码。</div>
        <div class="toolbar"><el-button size="small" @click="loadFiles">🔄 刷新</el-button></div>
        <div class="files-layout">
          <div class="file-list">
            <div v-if="!files.length" class="empty">沙盒里还没有文件</div>
            <div v-for="f in files" :key="f.path" class="file-item" :class="{ active: currentFile === f.path }" @click="openFile(f.path)">
              <span>📄 {{ f.path }}</span><small>{{ kb2(f.size) }}</small>
            </div>
          </div>
          <div class="file-view" v-if="currentFile">
            <div class="fv-head">{{ currentFile }} <small>（只读查看）</small></div>
            <pre class="fv-body">{{ fileContent }}</pre>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.kb-page { height: 100%; overflow-y: auto; padding: 14px 24px 40px; background: #fdf6ea; }
.hint { font-size: 12.5px; color: #9a8468; margin-bottom: 10px; }
.hint code { background: #fbeedb; padding: 1px 5px; border-radius: 4px; color: #8a5a2b; }
.toolbar { display: flex; gap: 8px; margin-bottom: 10px; }
.kb-editor :deep(textarea) { font-family: ui-monospace, Consolas, monospace; font-size: 13.5px; line-height: 1.75; background: #fffcf7; border-radius: 12px; }
.kb-preview { background: #fff; border: 1px solid #f0e2cc; border-radius: 12px; padding: 16px 20px; min-height: 500px; }
.kb-preview :deep(h1), .kb-preview :deep(h2), .kb-preview :deep(h3) { color: #6b4423; }
.kb-preview :deep(code) { background: #fbeedb; padding: 1px 5px; border-radius: 4px; }
.kb-preview :deep(blockquote) { border-left: 3px solid #ffb76b; margin: 6px 0; padding: 4px 10px; background: #fff8ec; color: #8a5a2b; }
.empty { color: #b8a385; text-align: center; padding: 30px; font-size: 13px; }
.note-card { background: #fffef8; border: 1px solid #f6e3b8; border-left: 4px solid #ffd166; border-radius: 10px; padding: 10px 14px; margin-bottom: 10px; box-shadow: 0 2px 0 #f3e6d2; }
.nc-head { display: flex; justify-content: space-between; font-size: 12px; color: #a08c72; margin-bottom: 4px; }
.nc-head b { color: #8a5a2b; font-size: 13px; }
.nc-body { font-size: 13.5px; color: #4b3320; white-space: pre-wrap; line-height: 1.7; }
.files-layout { display: grid; grid-template-columns: 280px 1fr; gap: 14px; }
.file-list { background: #fff; border: 1px solid #f0e2cc; border-radius: 12px; padding: 8px; max-height: 560px; overflow-y: auto; }
.file-item { display: flex; justify-content: space-between; font-size: 13px; padding: 6px 8px; border-radius: 8px; cursor: pointer; color: #5b4429; }
.file-item:hover { background: #fff3e0; }
.file-item.active { background: #ffe7c7; font-weight: 600; }
.file-item small { color: #b0895a; }
.file-view { background: #2b2118; border-radius: 12px; overflow: hidden; display: flex; flex-direction: column; }
.fv-head { padding: 8px 12px; color: #f8e7d0; font-size: 12.5px; border-bottom: 1px solid #4a3a2a; }
.fv-head small { color: #a08c72; }
.fv-body { margin: 0; padding: 12px 14px; color: #f8e7d0; font-size: 13px; line-height: 1.65; overflow: auto; max-height: 520px; white-space: pre-wrap; }
</style>
