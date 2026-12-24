import { createRouter, createWebHashHistory } from 'vue-router';
import ChatView from './views/ChatView.vue';
import AgentsView from './views/AgentsView.vue';
import IndustriesView from './views/IndustriesView.vue';
import McpView from './views/McpView.vue';
import KnowledgeView from './views/KnowledgeView.vue';
import SettingsView from './views/SettingsView.vue';

export default createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'chat', component: ChatView, meta: { title: '办公室', icon: '🏢' } },
    { path: '/industries', name: 'industries', component: IndustriesView, meta: { title: '行业', icon: '🌏' } },
    { path: '/agents', name: 'agents', component: AgentsView, meta: { title: '角色', icon: '👥' } },
    { path: '/mcp', name: 'mcp', component: McpView, meta: { title: 'MCP 工具', icon: '🔌' } },
    { path: '/knowledge', name: 'knowledge', component: KnowledgeView, meta: { title: '知识库 / 白板', icon: '📚' } },
    { path: '/settings', name: 'settings', component: SettingsView, meta: { title: '设置', icon: '⚙️' } },
  ],
});
