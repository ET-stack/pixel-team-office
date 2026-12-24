<script setup>
import { onMounted } from 'vue';
import { useRoute } from 'vue-router';
import { useAppStore } from './store';

const route = useRoute();
const store = useAppStore();
onMounted(() => store.loadAll());
</script>

<template>
  <div class="app-shell">
    <nav class="topbar">
      <div class="tb-brand"><span class="tb-logo">🧸</span><span class="tb-title">像素团队办公室</span><span class="tb-sub">Pixel Team Office</span></div>
      <div class="tb-nav">
        <router-link v-for="r in $router.options.routes" :key="r.path" :to="r.path" class="tb-link" :class="{ active: route.path === r.path }">
          <span>{{ r.meta.icon }}</span>{{ r.meta.title }}
        </router-link>
      </div>
      <div class="tb-right">
        <span class="tb-status" :class="{ ok: store.backendOk }">{{ store.backendOk ? '● 网关在线' : '○ 后端离线' }}</span>
      </div>
    </nav>
    <div class="tb-body">
      <router-view />
    </div>
  </div>
</template>
