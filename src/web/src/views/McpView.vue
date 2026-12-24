<script setup>
import { ref, reactive, onMounted } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api';
import { useAppStore } from '../store';

const store = useAppStore();
const cfg = ref({ servers: {} });
const testing = reactive({});
const results = reactive({});
const dialog = reactive({ open: false, key: '', isNew: false, form: null });

onMounted(async () => {
  if (!store.mcp.servers) await store.loadAll();
  cfg.value = JSON.parse(JSON.stringify(store.mcp));
});

function openEdit(key) {
  const s = cfg.value.servers[key];
  if (s.builtin) return;
  dialog.isNew = false; dialog.key = key;
  dialog.form = JSON.parse(JSON.stringify({ envText: Object.entries(s.env || {}).map(([k, v]) => `${k}=${v}`).join('\n'), ...s }));
  dialog.open = true;
}
function openNew() {
  dialog.isNew = true; dialog.key = '';
  dialog.form = { key: '', name: '', description: '', enabled: false, builtin: false, tools: [], command: 'npx', argsText: '', envText: '' };
  dialog.open = true;
}
function saveDialog() {
  const f = dialog.form;
  if (!f.name || !f.command) return ElMessage.warning('请填写名称和命令');
  if (dialog.isNew && !/^[\w-]+$/.test(f.key)) return ElMessage.warning('Key 只能包含字母数字、下划线和短横线');
  if (dialog.isNew && cfg.value.servers[f.key]) return ElMessage.warning('Key 已存在');
  const server = {
    name: f.name, description: f.description, enabled: f.enabled, builtin: false, tools: dialog.isNew ? [] : (cfg.value.servers[dialog.key]?.tools || []),
    command: f.command, args: String(f.argsText || '').split('\n').map(x => x.trim()).filter(Boolean),
    env: Object.fromEntries(String(f.envText || '').split('\n').map(l => l.trim()).filter(l => l && l.includes('=')).map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])),
  };
  if (!dialog.isNew) delete cfg.value.servers[dialog.key];
  cfg.value.servers[f.key] = server;
  dialog.open = false;
  ElMessage.success('已写入配置（记得点保存）');
}
function removeServer(key) {
  delete cfg.value.servers[key];
}
async function saveAll() {
  try { await api.saveMcp(cfg.value); await store.loadAll(); ElMessage.success('MCP 配置已保存'); } catch (e) { ElMessage.error(e.message); }
  results.text = '';
}
const refreshing = ref(false);
async function refreshAll() {
  refreshing.value = true;
  try {
    const r = await api.refreshMcp();
    cfg.value = JSON.parse(JSON.stringify(r));
    await store.loadAll();
    ElMessage.success('已刷新外部 MCP 工具列表');
  } catch (e) { ElMessage.error(e.message); }
  finally { refreshing.value = false; }
}
async function test(key) {
  await saveAll();
  testing[key] = true; results[key] = null;
  try {
    const r = await api.testMcp(key);
    results[key] = r.ok ? { ok: true, tools: r.tools } : { ok: false, error: r.error };
    if (r.ok) { cfg.value.servers[key].tools = r.tools.map(t => t.name); await store.loadAll(); }
  } catch (e) { results[key] = { ok: false, error: e.message }; }
  finally { testing[key] = false; }
}
</script>

<template>
  <div class="mcp-page">
    <div class="page-head">
      <div>
        <h2>🔌 MCP 工具</h2>
        <div class="sub">MCP（Model Context Protocol）服务器为角色提供额外工具：内置服务器随程序自带；外部服务器通过 stdio 命令启动（如 npx / uvx / node），勾选「启用」并在角色页分配后即可使用</div>
      </div>
      <div class="head-btns">
        <el-button size="small" :loading="refreshing" @click="refreshAll">⟳ 刷新外部工具</el-button>
        <el-button size="small" @click="openNew">＋ 添加外部 MCP</el-button>
        <el-button size="small" type="primary" @click="saveAll">💾 保存全部</el-button>
      </div>
    </div>

    <div class="mcp-grid">
      <div v-for="(s, key) in cfg.servers" :key="key" class="mcp-card" :class="{ off: !s.enabled }">
        <div class="mc-top">
          <div>
            <div class="mc-name">{{ s.name }} <code>{{ key }}</code> <span v-if="s.builtin" class="tag builtin">内置</span><span v-else class="tag ext">外部 stdio</span></div>
            <div class="mc-desc">{{ s.description }}</div>
          </div>
          <el-switch v-model="s.enabled" />
        </div>
        <div class="mc-cmd" v-if="!s.builtin"><code>{{ s.command }} {{ (s.args || []).join(' ') }}</code></div>
        <div class="mc-tools">
          <span class="label">提供工具：</span>
          <el-tag v-for="t in s.tools || []" :key="t" size="small" effect="plain" class="tool-tag">{{ t }}</el-tag>
          <span v-if="!(s.tools || []).length" class="sub">尚未加载，点击「测试连接」获取工具列表</span>
        </div>
        <div class="mc-result" v-if="results[key]">
          <template v-if="results[key].ok">✅ 连接成功，发现 {{ results[key].tools.length }} 个工具</template>
          <template v-else>❌ {{ results[key].error }}</template>
        </div>
        <div class="mc-actions">
          <el-button size="small" :loading="testing[key]" @click="test(key)">测试连接</el-button>
          <el-button size="small" v-if="!s.builtin" @click="openEdit(key)">编辑</el-button>
          <el-button size="small" type="danger" plain v-if="!s.builtin" @click="removeServer(key)">移除</el-button>
        </div>
      </div>
    </div>

    <el-dialog v-model="dialog.open" :title="dialog.isNew ? '添加外部 MCP 服务器' : '编辑 MCP 服务器'" width="560px">
      <el-form v-if="dialog.form" label-position="top" size="small">
        <el-row :gutter="12">
          <el-col :span="8"><el-form-item label="Key"><el-input v-model="dialog.form.key" :disabled="!dialog.isNew" placeholder="filesystem" /></el-form-item></el-col>
          <el-col :span="16"><el-form-item label="显示名称"><el-input v-model="dialog.form.name" placeholder="本地文件 MCP" /></el-form-item></el-col>
        </el-row>
        <el-form-item label="说明"><el-input v-model="dialog.form.description" /></el-form-item>
        <el-row :gutter="12">
          <el-col :span="8"><el-form-item label="启动命令"><el-input v-model="dialog.form.command" placeholder="npx" /></el-form-item></el-col>
          <el-col :span="16"><el-form-item label="参数（每行一个）">
            <el-input v-model="dialog.form.argsText" type="textarea" :rows="3" placeholder="-y&#10;@modelcontextprotocol/server-filesystem&#10;E:\some\dir" />
          </el-form-item></el-col>
        </el-row>
        <el-form-item label="环境变量（每行 KEY=VALUE）">
          <el-input v-model="dialog.form.envText" type="textarea" :rows="3" placeholder="AMAP_MAPS_API_KEY=xxxx" />
        </el-form-item>
        <el-form-item><el-switch v-model="dialog.form.enabled" active-text="启用" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog.open = false">取消</el-button>
        <el-button type="primary" @click="saveDialog">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.mcp-page { height: 100%; overflow-y: auto; padding: 18px 24px 40px; background: #fdf6ea; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 16px; }
.page-head h2 { margin: 0 0 4px; color: #6b4423; }
.sub { font-size: 12px; color: #a08c72; line-height: 1.6; }
.head-btns { display: flex; gap: 8px; flex-shrink: 0; }
.mcp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(380px, 1fr)); gap: 14px; }
.mcp-card { background: #fff; border: 1.5px solid #f0e2cc; border-radius: 14px; padding: 14px 16px; box-shadow: 0 2px 0 #f3e6d2; }
.mcp-card.off { opacity: .72; background: #fcf8f1; }
.mc-top { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; }
.mc-name { font-weight: 700; color: #4b3320; font-size: 15px; }
.mc-name code { font-size: 12px; color: #b0895a; background: #fbeedb; padding: 1px 5px; border-radius: 4px; margin-left: 4px; }
.tag { font-size: 11px; padding: 1px 6px; border-radius: 6px; margin-left: 4px; font-weight: 500; }
.tag.builtin { background: #dcfce7; color: #166534; }
.tag.ext { background: #e0e7ff; color: #3730a3; }
.mc-desc { font-size: 12.5px; color: #7c6448; margin: 6px 0; }
.mc-cmd { font-size: 12px; background: #2b2118; color: #f8e7d0; padding: 6px 10px; border-radius: 8px; margin-bottom: 8px; overflow-x: auto; }
.mc-tools { margin: 8px 0; display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.mc-tools .label { font-size: 12px; color: #9a8468; }
.tool-tag { font-family: ui-monospace, monospace; }
.mc-result { font-size: 12.5px; padding: 6px 10px; background: #fff8ec; border-radius: 8px; margin-bottom: 8px; color: #7c6448; white-space: pre-wrap; }
.mc-actions { display: flex; gap: 6px; }
</style>
