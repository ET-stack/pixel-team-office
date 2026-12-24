<script setup>
import { ref, reactive, computed, onMounted } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api';
import { useAppStore } from '../store';

const store = useAppStore();
const quota = ref({ ok: false, sites: {}, updated_at: 0, cached: false });
const qcfg = ref({ sites: {} });
const loading = ref(false);
const drafts = reactive({ discovery: '', maas: '', qiniu: '' });
const saving = reactive({});
const showCookies = ref(false);

const ORDER = ['discovery', 'maas', 'qiniu'];
const MAAS_UNIT = { TOKEN: 'Token', HOUR: '小时', CHAR: '字符', CREDIT: '积分' };

onMounted(() => { if (!store.agents.length) store.loadAll(); load(false); });

async function load(force = false) {
  if (loading.value) return;
  loading.value = true;
  try {
    const [q, c] = await Promise.all([api.quota(force), api.quotaConfig()]);
    quota.value = q;
    qcfg.value = c;
  } catch (e) { ElMessage.error('额度查询失败：' + e.message); }
  finally { loading.value = false; }
}

async function saveCookies(key) {
  const cookies = String(drafts[key] || '').trim();
  if (!cookies) return ElMessage.warning('请先粘贴 Cookie');
  saving[key] = true;
  try {
    qcfg.value = await api.saveQuotaConfig({ sites: { [key]: { cookies } } });
    drafts[key] = '';
    ElMessage.success('Cookie 已保存，正在重新查询…');
    await load(true);
  } catch (e) { ElMessage.error('保存失败：' + e.message); }
  finally { saving[key] = false; }
}

async function toggleSite(key, enabled) {
  try { qcfg.value = await api.saveQuotaConfig({ sites: { [key]: { enabled } } }); await load(true); }
  catch (e) { ElMessage.error(e.message); }
}

const siteData = key => quota.value.sites?.[key]?.data || { ok: false, error: '暂无数据' };

const quickSummary = computed(() => {
  const out = [];
  const d = siteData('discovery');
  out.push({ key: 'discovery', label: '书生', text: d.ok ? `${fmt(d.balance?.available_credits)} 积分` : '—', ok: d.ok });
  const m = siteData('maas');
  out.push({ key: 'maas', label: '云知声', text: m.ok ? `本周积分 ${fmt(m.subscription?.weeklyPointsRemain)} / ${fmt(m.subscription?.weeklyPointsTotal)}` : '—', ok: m.ok });
  const q = siteData('qiniu');
  out.push({ key: 'qiniu', label: '七牛云', text: q.ok ? `余额 ${fmt(q.balance, 2)} 元` : '—', ok: q.ok });
  return out;
});

function fmt(n, digits = 2) {
  if (n === null || n === undefined || n === '' || isNaN(n)) return '—';
  const v = Number(n);
  const fixed = Math.abs(v) >= 1000 ? v.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) : v.toFixed(digits);
  return fixed;
}
function fmtInt(n) {
  if (n === null || n === undefined || isNaN(n)) return '—';
  return Math.round(Number(n)).toLocaleString('zh-CN');
}
function fmtTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function barWidth(used, total) { if (!total) return 0; return Math.min(100, Math.max(0, (used / total) * 100)); }
function barClass(p) { return p >= 90 ? 'danger' : p >= 70 ? 'warn' : ''; }
function maasUnit(u) { return MAAS_UNIT[u] || u || ''; }
function maasReset(sub) {
  const parts = [];
  if (sub.window5hResetInMinutes !== undefined) {
    const h = sub.window5hResetInHours || 0, m = sub.window5hResetInMinutes || 0;
    parts.push(h > 0 ? `${h}小时${m}分后恢复` : `${m}分后恢复`);
  }
  return parts.join(' · ');
}
function maasWeeklyReset(sub) {
  const bits = [];
  if (sub.weeklyResetInDays !== undefined) bits.push(`${sub.weeklyResetInDays} 天后重置`);
  if (sub.pointsBatchExpiresAt) bits.push(`到期 ${String(sub.pointsBatchExpiresAt).slice(0, 10)}`);
  return bits.join(' · ');
}
</script>

<template>
  <div class="settings-page">
    <div class="page-head">
      <div>
        <h2>⚙️ 设置 · 模型剩余总量</h2>
        <div class="sub">聚合三家免费模型平台的剩余额度 / 总量 / 用量（Cookie 存于 <code>data/profiles/quota.json</code>，已 gitignore）</div>
      </div>
      <div class="head-btns">
        <span class="upd">数据时间：{{ fmtTime(quota.updated_at) }}<template v-if="quota.cached">（缓存）</template></span>
        <el-button type="primary" size="small" :loading="loading" @click="load(true)">⟳ 刷新额度</el-button>
      </div>
    </div>

    <!-- 速览 -->
    <div class="quick-row">
      <div v-for="s in quickSummary" :key="s.key" class="quick-chip" :class="{ err: !s.ok }">
        <span class="qc-label">{{ s.label }}</span>
        <span class="qc-val">{{ s.text }}</span>
      </div>
    </div>

    <!-- 模型配置摘要 -->
    <section class="card">
      <div class="card-title">🧠 当前模型配置</div>
      <div class="cfg-grid">
        <div><span class="k">网关</span><code>{{ store.gateway || '—' }}</code></div>
        <div><span class="k">默认模型</span><code>{{ store.defaultModel || '—' }}</code></div>
        <div><span class="k">免费模型</span>{{ store.freeModels.length }} 个（Claude Code 网关）</div>
        <div><span class="k">本地兜底</span><code>{{ store.localModels.join(' / ') || '—' }}</code></div>
      </div>
      <div class="chain"><span class="k">自动回退链</span><span v-for="(m, i) in store.fallbackChain" :key="m" class="chain-item"><code>{{ m }}</code><span v-if="i < store.fallbackChain.length - 1" class="arrow">→</span></span></div>
      <div class="thinking-note">思考档位：已设为中低档（书生 deepseek 关闭、qwen 中档 1024 tokens；云知声 / 本地 low），不拉满。</div>
    </section>

    <!-- 三家额度 -->
    <div class="quota-grid">
      <section v-for="key in ORDER" :key="key" class="card quota-card">
        <div class="card-head">
          <div>
            <div class="card-title">
              {{ key === 'discovery' ? '📚 书生·端砚 Intern InkStone' : key === 'maas' ? '🎙️ 云知声 MaaS' : '☁️ 七牛云' }}
              <span v-if="siteData(key).ok" class="pill ok">✓ 正常</span>
              <span v-else class="pill err">✗ 不可用</span>
            </div>
            <div class="card-meta">
              <a :href="quota.sites?.[key]?.page_url || qcfg.sites?.[key]?.page_url" target="_blank" rel="noreferrer">打开控制台 ↗</a>
              <span v-if="siteData(key).duration_ms !== undefined">· {{ siteData(key).duration_ms }} ms</span>
            </div>
          </div>
        </div>

        <!-- 错误 -->
        <template v-if="!siteData(key).ok">
          <div class="err-box">
            <div class="err-msg">⚠️ {{ siteData(key).error || '查询失败' }}</div>
            <div v-if="siteData(key).hint" class="err-hint">{{ siteData(key).hint }}</div>
            <div class="err-tip">在下方「Cookie 配置」粘贴新的控制台 Cookie 后点保存即可重新查询。</div>
          </div>
        </template>

        <!-- 书生·端砚 -->
        <template v-else-if="key === 'discovery'">
          <div class="big-num">
            <span>{{ fmt(siteData(key).balance?.available_credits) }}</span>
            <small>积分可用</small>
          </div>
          <div class="sub-line">
            <template v-if="siteData(key).user?.phone">账号 {{ siteData(key).user.phone }} · </template>
            <template v-if="siteData(key).balance?.rpm_limit">RPM {{ siteData(key).balance.rpm_limit }} · </template>
            <template v-if="siteData(key).balance?.tpm_limit">TPM {{ fmtInt(siteData(key).balance.tpm_limit) }} · </template>
            {{ siteData(key).balance?.active_package_count || 0 }} 个生效套餐
          </div>

          <div v-for="w in siteData(key).balance?.windows || []" :key="w.key" class="win">
            <div class="win-row">
              <span>{{ w.label }}已用 {{ fmt(w.used) }} / {{ fmt(w.limit) }}</span>
              <span class="r">剩余 {{ fmt(w.remaining) }}<template v-if="w.next_recover_at"> · 恢复于 {{ w.next_recover_at.slice(11, 16) }}</template></span>
            </div>
            <div class="bar" :class="barClass(barWidth(w.used, w.limit))"><i :style="{ width: barWidth(w.used, w.limit) + '%' }" /></div>
          </div>

          <template v-if="siteData(key).usage?.total_tokens !== undefined">
            <div class="section-label">最近 30 天用量（{{ siteData(key).usage.start_date }} ~ {{ siteData(key).usage.end_date }}）</div>
            <div class="stats">
              <div class="stat"><b>{{ fmtInt(siteData(key).usage.request_count) }}</b><span>请求次数</span></div>
              <div class="stat"><b>{{ fmtInt(siteData(key).usage.total_tokens) }}</b><span>总 Tokens</span></div>
              <div class="stat"><b>{{ fmt(siteData(key).usage.consumed_credits) }}</b><span>消耗积分</span></div>
              <div class="stat"><b>{{ fmtInt(siteData(key).usage.output_tokens) }}</b><span>输出 Tokens</span></div>
            </div>
            <template v-if="(siteData(key).usage.models || []).length">
              <div class="section-label">模型消耗排名</div>
              <div v-for="m in siteData(key).usage.models.slice(0, 8)" :key="m.model" class="rank-item">
                <span class="m">{{ m.model }}</span>
                <div class="bar"><i :style="{ width: Math.max(2, (m.credits / Math.max(...siteData(key).usage.models.map(x => x.credits), 0.001)) * 100) + '%' }" /></div>
                <span class="v">{{ fmt(m.credits) }} 分</span>
              </div>
            </template>
          </template>
        </template>

        <!-- 云知声 MaaS -->
        <template v-else-if="key === 'maas'">
          <template v-if="siteData(key).subscription">
            <div class="big-num">
              <span>{{ fmt(siteData(key).subscription.weeklyPointsRemain) }}</span>
              <small>/ {{ fmt(siteData(key).subscription.weeklyPointsTotal) }} 本周积分剩余</small>
            </div>
            <div class="sub-line">
              <template v-if="siteData(key).subscription.planName">套餐：{{ siteData(key).subscription.planName }} · </template>
              {{ siteData(key).subscription.status || '' }}
            </div>
            <div v-if="siteData(key).subscription.weeklyPointsTotal !== undefined" class="win">
              <div class="win-row">
                <span>本周积分已用 {{ fmt(siteData(key).subscription.weeklyPointsUsed) }} / {{ fmt(siteData(key).subscription.weeklyPointsTotal) }}</span>
                <span class="r">{{ maasWeeklyReset(siteData(key).subscription) }}</span>
              </div>
              <div class="bar" :class="barClass(barWidth(siteData(key).subscription.weeklyPointsUsed, siteData(key).subscription.weeklyPointsTotal))">
                <i :style="{ width: barWidth(siteData(key).subscription.weeklyPointsUsed, siteData(key).subscription.weeklyPointsTotal) + '%' }" />
              </div>
            </div>
            <div v-if="siteData(key).subscription.window5hLimit !== undefined" class="win">
              <div class="win-row">
                <span>5 小时窗口已用 {{ fmt(siteData(key).subscription.window5hUsed) }} / {{ fmt(siteData(key).subscription.window5hLimit) }}</span>
                <span class="r">剩余 {{ fmt(siteData(key).subscription.window5hRemain) }}<template v-if="maasReset(siteData(key).subscription)"> · {{ maasReset(siteData(key).subscription) }}</template></span>
              </div>
              <div class="bar" :class="barClass(barWidth(siteData(key).subscription.window5hUsed, siteData(key).subscription.window5hLimit))">
                <i :style="{ width: barWidth(siteData(key).subscription.window5hUsed, siteData(key).subscription.window5hLimit) + '%' }" />
              </div>
            </div>

            <!-- 免费模型额度：模型 / 剩余 / 总量 / 用量 -->
            <template v-if="(siteData(key).subscription.giftQuotas || []).length">
              <div class="section-label">免费模型额度（模型 · 剩余 / 总量 · 用量）</div>
              <table class="ledger">
                <thead><tr><th>模型</th><th>剩余 / 总量</th><th class="th-used">用量</th></tr></thead>
                <tbody>
                  <tr v-for="q in siteData(key).subscription.giftQuotas" :key="q.modelId">
                    <td><code>{{ q.modelId }}</code></td>
                    <td class="num">
                      <b>{{ fmtInt(q.remainAmount) }}</b> / {{ fmtInt(q.totalAmount) }} {{ maasUnit(q.unit) }}
                      <div class="bar sm" :class="barClass(barWidth(q.usedAmount, q.totalAmount))"><i :style="{ width: Math.min(100, Math.max(1, barWidth(q.usedAmount, q.totalAmount))) + '%' }" /></div>
                    </td>
                    <td class="num">{{ fmtInt(q.usedAmount) }} {{ maasUnit(q.unit) }}</td>
                  </tr>
                </tbody>
              </table>
            </template>
          </template>

          <template v-if="(siteData(key).remain || []).length">
            <div class="section-label">剩余额度接口（/manager/bd/users/remain）</div>
            <div class="remain-row">
              <span v-for="r in siteData(key).remain" :key="r.model" class="remain-chip"><code>{{ r.model }}</code> 剩余 {{ fmtInt(r.remain) }}</span>
            </div>
          </template>
        </template>

        <!-- 七牛云 -->
        <template v-else-if="key === 'qiniu'">
          <div class="big-num">
            <span>{{ fmt(siteData(key).balance, 2) }}</span>
            <small>元账户余额（{{ siteData(key).currency || 'CNY' }}）</small>
          </div>
          <div class="sub-line">
            <template v-if="siteData(key).user?.nickname">{{ siteData(key).user.nickname }} · </template>
            <template v-if="siteData(key).user?.email">{{ siteData(key).user.email }} · </template>
            <template v-if="siteData(key).user?.mobile">{{ siteData(key).user.mobile }}</template>
          </div>

          <div class="section-label">Token 套餐 / 资源包</div>
          <div v-if="!(siteData(key).respacks || []).length" class="empty">暂无资源包。</div>
          <div v-for="(p, i) in siteData(key).respacks || []" :key="i" class="pack">
            <div class="win-row">
              <b>{{ p.name || p.item_code || '资源包' }}</b>
              <span class="pill" :class="{ ok: p.in_use }">{{ p.status }}</span>
            </div>
            <div class="win-row">
              <span>已用 {{ fmtInt(p.used) }} / 总量 {{ fmtInt(p.total) }} {{ p.unit }}</span>
              <span class="r">剩余 {{ fmtInt(Math.max(0, p.total - p.used)) }} {{ p.unit }}</span>
            </div>
            <div class="bar" :class="barClass(barWidth(p.used, p.total))"><i :style="{ width: barWidth(p.used, p.total) + '%' }" /></div>
            <div v-if="p.start || p.end" class="legend">有效期：{{ p.start || '?' }} ~ {{ p.end || '?' }}</div>
          </div>

          <div class="section-label">财务概览</div>
          <div class="stats">
            <div class="stat"><b>{{ fmt(siteData(key).cost?.balance, 2) }}</b><span>余额（元）</span></div>
            <div class="stat"><b>{{ fmt(siteData(key).cost?.coupon, 2) }}</b><span>代金券（元）</span></div>
            <div class="stat"><b>{{ fmt(siteData(key).cost?.cost, 2) }}</b><span>本月消费（元）</span></div>
            <div v-if="siteData(key).cost?.arrear_money > 0" class="stat"><b>{{ fmt(siteData(key).cost.arrear_money, 2) }}</b><span>欠费（元）</span></div>
          </div>
        </template>

        <div v-if="siteData(key).updated_at" class="updated">数据时间：{{ fmtTime(siteData(key).updated_at) }}</div>
      </section>
    </div>

    <!-- Cookie 配置 -->
    <section class="card">
      <div class="card-head">
        <div class="card-title">🍪 Cookie 配置 <span class="muted">（Cookie 失效返回 401 / 重定向时在这里更新，含 HttpOnly 的完整 Cookie）</span></div>
        <el-button size="small" text @click="showCookies = !showCookies">{{ showCookies ? '收起 ▴' : '展开配置 ▾' }}</el-button>
      </div>
      <div v-if="showCookies" class="cookie-grid">
        <div v-for="key in ORDER" :key="key" class="cookie-box">
          <div class="cb-head">
            <b>{{ qcfg.sites?.[key]?.label || key }}</b>
            <span class="pill" :class="qcfg.sites?.[key]?.hasCookies ? 'ok' : 'err'">{{ qcfg.sites?.[key]?.hasCookies ? `已配置（${qcfg.sites[key].cookiesLength} 字符）` : '未配置' }}</span>
            <el-switch :model-value="qcfg.sites?.[key]?.enabled !== false" size="small" @change="v => toggleSite(key, v)" />
          </div>
          <div class="cb-hint">{{ qcfg.sites?.[key]?.hint }}</div>
          <el-input v-model="drafts[key]" type="textarea" :rows="2" resize="none" placeholder="粘贴控制台 Cookie（a=1; b=2 或 DevTools 表格复制均可）" />
          <div class="cb-actions">
            <el-button size="small" type="primary" :loading="saving[key]" @click="saveCookies(key)">保存并重新查询</el-button>
            <a class="cb-link" :href="qcfg.sites?.[key]?.page_url" target="_blank" rel="noreferrer">去控制台 ↗</a>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-page { height: 100%; overflow-y: auto; padding: 18px 24px 40px; background: #fdf6ea; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 12px; }
.page-head h2 { margin: 0 0 4px; color: #6b4423; }
.sub { font-size: 12px; color: #a08c72; line-height: 1.6; }
.sub code, .card-title code, .cert code { font-size: 12px; }
.head-btns { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
.upd { font-size: 12px; color: #a08c72; }
.quick-row { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
.quick-chip { background: #fff; border: 1.5px solid #f0e2cc; border-radius: 12px; padding: 7px 14px; display: flex; gap: 8px; align-items: baseline; box-shadow: 0 2px 0 #f3e6d2; }
.quick-chip.err { opacity: .65; }
.qc-label { font-size: 12px; color: #9a8468; }
.qc-val { font-weight: 800; color: #5b3a1a; font-size: 14px; }

.card { background: #fff; border: 1.5px solid #f0e2cc; border-radius: 14px; padding: 14px 16px; box-shadow: 0 2px 0 #f3e6d2; margin-bottom: 14px; }
.card-title { font-weight: 800; color: #5b3a1a; font-size: 15px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.card-title .muted { font-size: 12px; font-weight: 400; color: #a08c72; }
.cfg-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 6px 18px; margin-top: 10px; font-size: 13px; color: #5b4630; }
.k { color: #9a8468; font-size: 12px; margin-right: 6px; }
.chain { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 4px; align-items: center; font-size: 12.5px; }
.chain-item { display: inline-flex; align-items: center; gap: 4px; }
.arrow { color: #b0895a; }
.thinking-note { margin-top: 6px; font-size: 12px; color: #9a8468; }

.quota-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(440px, 1fr)); gap: 14px; }
.quota-card { margin-bottom: 0; min-width: 0; }
.card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; margin-bottom: 8px; }
.card-meta { font-size: 12px; color: #a08c72; margin-top: 3px; }
.card-meta a { color: #c96a10; text-decoration: none; }
.card-meta a:hover { text-decoration: underline; }
.pill { font-size: 11px; padding: 1px 8px; border-radius: 999px; background: #f3ede3; color: #8b7458; font-weight: 600; white-space: nowrap; }
.pill.ok { background: #dcfce7; color: #166534; }
.pill.err { background: #fee2e2; color: #b91c1c; }

.big-num { font-size: 30px; font-weight: 900; color: #6b3a0c; line-height: 1.15; margin: 4px 0 2px; }
.big-num small { font-size: 12px; font-weight: 500; color: #9a8468; margin-left: 6px; }
.sub-line { font-size: 12px; color: #8b7458; margin-bottom: 8px; }
.win { margin-top: 8px; }
.win-row { display: flex; justify-content: space-between; gap: 10px; font-size: 12.5px; color: #6b5438; }
.win-row .r { color: #b45309; font-weight: 600; white-space: nowrap; }
.bar { height: 7px; background: #f3e6d2; border-radius: 999px; overflow: hidden; margin-top: 4px; }
.bar.sm { height: 5px; margin-top: 5px; }
.bar i { display: block; height: 100%; background: #f08a24; border-radius: 999px; }
.bar.warn i { background: #f59e0b; }
.bar.danger i { background: #ef4444; }
.section-label { font-size: 12px; font-weight: 700; color: #8b7458; margin: 12px 0 5px; border-top: 1px dashed #f0e2cc; padding-top: 8px; }
.stats { display: flex; flex-wrap: wrap; gap: 8px; }
.stat { background: #fffaf2; border: 1px solid #f3e6d2; border-radius: 10px; padding: 7px 12px; min-width: 96px; }
.stat b { display: block; font-size: 15px; color: #5b3a1a; }
.stat span { font-size: 11px; color: #9a8468; }
.rank-item { display: flex; align-items: center; gap: 8px; font-size: 12px; margin-bottom: 4px; }
.rank-item .m { width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rank-item .bar { flex: 1; margin-top: 0; }
.rank-item .v { width: 70px; text-align: right; color: #8b7458; }

.ledger { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.ledger th { text-align: left; color: #9a8468; font-weight: 600; padding: 4px 6px; border-bottom: 1px solid #f0e2cc; }
.ledger td { padding: 6px; border-bottom: 1px dashed #f3e6d2; color: #5b4630; vertical-align: top; }
.ledger td.num, .ledger th.th-used { text-align: right; font-variant-numeric: tabular-nums; }
.ledger td code { background: #fbeedb; color: #8a5a24; padding: 1px 5px; border-radius: 4px; font-size: 12px; }
.ledger .bar { min-width: 90px; }
.remain-row { display: flex; flex-wrap: wrap; gap: 6px; }
.remain-chip { font-size: 12px; background: #fffaf2; border: 1px solid #f3e6d2; border-radius: 8px; padding: 3px 8px; color: #6b5438; }
.pop-empty, .empty { font-size: 12px; color: #b09a7e; padding: 6px 0; }
.pack { background: #fffaf2; border: 1px solid #f3e6d2; border-radius: 10px; padding: 8px 10px; margin-bottom: 8px; font-size: 12.5px; }
.legend { font-size: 11px; color: #a08c72; margin-top: 4px; }
.err-box { background: #fff5f5; border: 1px solid #fecaca; border-radius: 10px; padding: 10px 12px; font-size: 12.5px; color: #7f1d1d; }
.err-msg { font-weight: 700; margin-bottom: 4px; }
.err-hint { color: #9b4d4d; line-height: 1.6; white-space: pre-wrap; }
.err-tip { color: #b45309; margin-top: 6px; }
.updated { font-size: 11px; color: #bfa98c; margin-top: 10px; }

.cookie-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 12px; margin-top: 10px; }
.cookie-box { background: #fffaf2; border: 1px solid #f3e6d2; border-radius: 10px; padding: 10px 12px; }
.cb-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 13px; color: #5b3a1a; flex-wrap: wrap; }
.cb-head .el-switch { margin-left: auto; }
.cb-hint { font-size: 11.5px; color: #9a8468; line-height: 1.5; margin-bottom: 6px; }
.cb-actions { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
.cb-link { font-size: 12px; color: #c96a10; text-decoration: none; }
</style>