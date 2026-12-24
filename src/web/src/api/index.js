async function req(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

export const api = {
  health: () => req('GET', '/api/health'),
  models: () => req('GET', '/api/models'),
  agents: (industry) => req('GET', '/api/agents' + (industry ? '?industry=' + encodeURIComponent(industry) : '')),
  industries: () => req('GET', '/api/industries'),
  createIndustry: b => req('POST', '/api/industries', b),
  updateIndustry: (id, b) => req('PUT', `/api/industries/${id}`, b),
  deleteIndustry: id => req('DELETE', `/api/industries/${id}`),
  industryKb: id => req('GET', `/api/industries/${id}/kb`),
  saveIndustryKb: (id, content) => req('PUT', `/api/industries/${id}/kb`, { content }),
  saveAgent: a => (a._isNew ? req('POST', '/api/agents', a) : req('PUT', `/api/agents/${encodeURIComponent(a.oldId || a.id)}`, a)),
  deleteAgent: id => req('DELETE', `/api/agents/${encodeURIComponent(id)}`),
  testAgent: a => req('POST', '/api/agents/test', a),
  mcp: () => req('GET', '/api/mcp'),
  saveMcp: cfg => req('PUT', '/api/mcp', cfg),
  testMcp: key => req('POST', '/api/mcp/test', { key }),
  refreshMcp: () => req('POST', '/api/mcp/refresh'),
  kb: () => req('GET', '/api/kb'),
  saveKb: content => req('PUT', '/api/kb', { content }),
  communicationPolicy: () => req('GET', '/api/communication-policy'),
  saveCommunicationPolicy: content => req('PUT', '/api/communication-policy', { content }),
  humanize: (text, model) => req('POST', '/api/humanize', { text, model }),
  skills: () => req('GET', '/api/skills'),
  skill: id => req('GET', '/api/skills/' + encodeURIComponent(id)),
  applySkill: (id, body) => req('POST', `/api/skills/${encodeURIComponent(id)}/apply`, body),
  notes: () => req('GET', '/api/notes'),
  sandbox: () => req('GET', '/api/sandbox'),
  sandboxFile: p => req('GET', '/api/sandbox/file?path=' + encodeURIComponent(p)),
  groups: () => req('GET', '/api/groups'),
  createGroup: b => req('POST', '/api/groups', b),
  group: id => req('GET', `/api/groups/${id}`),
  updateGroup: (id, b) => req('PATCH', `/api/groups/${id}`, b),
  deleteGroup: id => req('DELETE', `/api/groups/${id}`),
  sendMessage: (id, text) => req('POST', `/api/groups/${id}/messages`, { text }),
  stop: id => req('POST', `/api/groups/${id}/stop`),
  reset: id => req('POST', `/api/groups/${id}/reset`),
  summary: (id, ask) => req('POST', `/api/groups/${id}/summary`, { ask }),
  quota: (force) => req('GET', '/api/quota' + (force ? '?refresh=1' : '')),
  quotaConfig: () => req('GET', '/api/quota/config'),
  saveQuotaConfig: patch => req('PUT', '/api/quota/config', patch),
  feeding: (agentId) => req('GET', '/api/feeding' + (agentId ? '?agentId=' + encodeURIComponent(agentId) : '')),
  feed: (agentId, foodId, from) => req('POST', '/api/feeding/feed', { agentId, foodId, from }),
  resetFeeding: (agentId) => req('POST', '/api/feeding/reset', { agentId }),
  // 地图互动：角色走动碰到其他角色 → 按性格 + 当前状态（饱腹/心情/好感/重复碰撞）返回反馈
  mapTouch: (agentId, fromId, fromName) => req('POST', '/api/map/touch', { agentId, fromId, fromName }),
  mapState: (agentId) => req('GET', '/api/map/state' + (agentId ? '?agentId=' + encodeURIComponent(agentId) : '')),
};

/** 订阅会话 SSE 流 */
export function subscribeStream(groupId, onEvent) {
  const es = new EventSource(`/api/groups/${groupId}/stream`);
  es.onmessage = e => { try { onEvent(JSON.parse(e.data)); } catch {} };
  return () => es.close();
}
