import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { api } from './api';

export const useAppStore = defineStore('app', () => {
  const agents = ref([]);
  const industries = ref([]);
  const agentsLoading = ref(false);
  const models = ref([]);          // 全部可选模型（Claude Code 免费模型在前，本地兜底在后）
  const freeModels = ref([]);      // Claude Code 免费网关模型：书生 intern/* / 云知声 unisound/* / 七牛 qiniu/*
  const localModels = ref([]);     // 本地兜底模型（免费模型都不可用时自动回落）
  const ccModels = ref([]);        // Claude Code 配置里点名的免费模型（标注 ★）
  const defaultModel = ref('');    // 新建角色时的默认模型
  const fallbackChain = ref([]);   // 模型失败时的自动回退顺序
  const mcp = ref({ servers: {} });
  const skills = ref([]);          // 已安装技能（项目 .agents/skills 下的 SKILL.md）
  const skillDirs = ref([]);
  const backendOk = ref(true);
  const gateway = ref('');

  async function loadAll() {
    agentsLoading.value = true;
    try {
      const [a, m, mc, h, ind, sk] = await Promise.all([api.agents(), api.models().catch(() => ({ models: [] })), api.mcp(), api.health().catch(() => null), api.industries().catch(() => ({ industries: [] })), api.skills().catch(() => ({ skills: [] }))]);
      agents.value = a.agents;
      industries.value = ind.industries;
      skills.value = sk.skills || [];
      skillDirs.value = sk.dirs || [];
      models.value = m.models?.length ? m.models : ['intern/deepseek-v4.1-flash-1017', 'unisound/u2-flash', 'deepseek-v4.1-flash'];
      freeModels.value = m.freeModels || [];
      localModels.value = m.localModels || [];
      ccModels.value = m.claudeCode || [];
      defaultModel.value = m.defaultModel || freeModels.value[0] || models.value[0] || '';
      fallbackChain.value = m.fallback || [];
      mcp.value = mc;
      backendOk.value = !!h;
      gateway.value = h?.gateway || '';
    } catch (e) {
      backendOk.value = false;
    } finally {
      agentsLoading.value = false;
    }
  }
  const agentById = computed(() => Object.fromEntries(agents.value.map(a => [a.id, a])));
  const industryById = computed(() => Object.fromEntries(industries.value.map(i => [i.id, i])));
  /** 某行业（或全局）的成员角色 id 列表 */
  function industryAgents(indId) {
    if (!indId) return agents.value.filter(a => !a.industry);
    const ind = industryById.value[indId];
    const ids = ind?.memberIds || agents.value.filter(a => a.industry === indId).map(a => a.id);
    return ids.map(id => agentById.value[id]).filter(Boolean);
  }
  return { agents, industries, agentsLoading, agentById, industryById, industryAgents, models, freeModels, localModels, ccModels, defaultModel, fallbackChain, mcp, skills, skillDirs, backendOk, gateway, loadAll };
});