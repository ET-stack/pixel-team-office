// 模型剩余额度（总量 / 剩余 / 用量）查询（书生·端砚 / 云知声 MaaS / 七牛云）
// 零依赖：只用 Node 全局 fetch。三家控制台都要登录 Cookie，配置存于私有目录 data/profiles/quota.json（已 gitignore，不入库）；
// 首次启动若 quota.json 不存在，可用环境变量 TEAM_QUOTA_LEGACY_CONFIG 指定旧配置文件导入 Cookie。
import fs from 'node:fs';
import path from 'node:path';
import { PROFILES_DIR } from './store.js';

const QUOTA_FILE = path.join(PROFILES_DIR, 'quota.json');

const LEGACY_CANDIDATES = [process.env.TEAM_QUOTA_LEGACY_CONFIG].filter(Boolean);

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const SITE_META = {
  discovery: {
    label: '书生·端砚 Intern InkStone',
    page_url: 'https://discovery.intern-ai.org.cn/token-plan/points',
    hint: '请登录 discovery.intern-ai.org.cn 后，把浏览器 Cookie（含 uaa-token）粘贴到下面（F12 → 应用 → Cookie）。',
  },
  maas: {
    label: '云知声 MaaS',
    page_url: 'https://maas.unisound.com/admin/subscript',
    hint: 'maas.unisound.com 使用 httpOnly 会话 Cookie（document.cookie 复制不到）。请打开 F12 → 应用 → Cookie → https://maas.unisound.com，把全部 Cookie（含 HttpOnly）复制粘贴到下面。',
  },
  qiniu: {
    label: '七牛云',
    page_url: 'https://portal.qiniu.com/developer/user/profile',
    hint: 'portal.qiniu.com 使用 httpOnly 登录会话 Cookie（PORTAL_SESSION 等）。请打开 F12 → 应用 → Cookie → https://portal.qiniu.com，复制全部 Cookie（含 HttpOnly）粘贴到下面。',
  },
};

function defaultConfig() {
  const sites = {};
  for (const [k, m] of Object.entries(SITE_META)) sites[k] = { enabled: true, label: m.label, page_url: m.page_url, cookies: '' };
  return { refresh_interval_seconds: 300, sites };
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function normalizeConfig(cfg) {
  const def = defaultConfig();
  const out = { refresh_interval_seconds: Number(cfg?.refresh_interval_seconds) || def.refresh_interval_seconds, sites: {} };
  for (const [k, d] of Object.entries(def.sites)) {
    const s = cfg?.sites?.[k] || {};
    out.sites[k] = {
      enabled: s.enabled !== false,
      label: s.label || d.label,
      page_url: s.page_url || d.page_url,
      cookies: String(s.cookies || ''),
    };
  }
  return out;
}

/** 首次运行：quota.json 不存在时，尝试从 TEAM_QUOTA_LEGACY_CONFIG 指定的旧配置导入 Cookie */
function seedFromLegacy() {
  for (const f of LEGACY_CANDIDATES) {
    try {
      if (fs.existsSync(f)) {
        const legacy = JSON.parse(fs.readFileSync(f, 'utf8'));
        const cfg = normalizeConfig(legacy);
        writeJson(QUOTA_FILE, cfg);
        return cfg;
      }
    } catch { /* 忽略，尝试下一个 */ }
  }
  return null;
}

export function loadConfig() {
  if (!fs.existsSync(QUOTA_FILE)) {
    const seeded = seedFromLegacy();
    if (seeded) return seeded;
  }
  try {
    return normalizeConfig(JSON.parse(fs.readFileSync(QUOTA_FILE, 'utf8')));
  } catch {
    return normalizeConfig(null);
  }
}

/** 给前端看的配置（不返回 Cookie 明文，只告诉是否已配置） */
export function publicConfig() {
  const cfg = loadConfig();
  const sites = {};
  for (const [k, s] of Object.entries(cfg.sites)) {
    sites[k] = {
      label: s.label,
      enabled: s.enabled,
      page_url: s.page_url,
      hint: SITE_META[k]?.hint || '',
      hasCookies: Boolean(String(s.cookies || '').trim()),
      cookiesLength: String(s.cookies || '').trim().length,
    };
  }
  return { refresh_interval_seconds: cfg.refresh_interval_seconds, sites };
}

/** 更新某站点的 Cookie / 启用状态 */
export function saveConfig(patch = {}) {
  const cfg = loadConfig();
  for (const [k, s] of Object.entries(patch.sites || {})) {
    if (!cfg.sites[k] || !s || typeof s !== 'object') continue;
    if (s.cookies !== undefined) cfg.sites[k].cookies = String(s.cookies || '').trim();
    if (s.enabled !== undefined) cfg.sites[k].enabled = Boolean(s.enabled);
  }
  if (patch.refresh_interval_seconds !== undefined) {
    const n = Number(patch.refresh_interval_seconds);
    if (Number.isFinite(n) && n >= 30) cfg.refresh_interval_seconds = Math.round(n);
  }
  writeJson(QUOTA_FILE, cfg);
  cache = { at: 0, data: null };
  return publicConfig();
}

// ---------- Cookie / HTTP 工具（与 ai-dashboard/adapters/common.py 行为一致） ----------

export function parseCookies(cookieStr) {
  const result = {};
  if (!cookieStr) return result;
  const addPair = text => {
    text = String(text || '').trim().replace(/;+$/, '');
    if (!text) return;
    const i = text.indexOf('=');
    if (i >= 0) {
      result[text.slice(0, i).trim()] = text.slice(i + 1).trim();
    } else if (text.includes('\t')) {
      const parts = text.split('\t').filter(p => p.trim());
      if (parts.length >= 2 && !parts[0].includes('=')) result[parts[0].trim()] = parts[1].trim();
    }
  };
  for (const chunk of String(cookieStr).replace(/\r\n/g, '\n').split(';')) {
    for (const line of chunk.split('\n')) addPair(line);
  }
  return result;
}

function cookieHeader(cookieStr) {
  return Object.entries(parseCookies(cookieStr)).map(([k, v]) => `${k}=${v}`).join('; ');
}

class ApiError extends Error {
  constructor(message, detail = '') {
    super(message);
    this.message = message;
    this.detail = detail;
  }
}

function timeoutSignal(ms) {
  try { return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined; } catch { return undefined; }
}

async function httpRequest(base, method, pathName, { params, cookie, bearer, body, extraHeaders, timeout = 20000 } = {}) {
  let url = String(base).replace(/\/+$/, '') + pathName;
  if (params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) qs.append(k, String(v));
    const q = qs.toString();
    if (q) url += '?' + q;
  }
  const headers = {
    'User-Agent': UA,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };
  if (cookie) headers.Cookie = cookieHeader(cookie);
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (extraHeaders) Object.assign(headers, extraHeaders);
  let resp;
  try {
    resp = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual', signal: timeoutSignal(timeout) });
  } catch (e) {
    throw new ApiError('网络请求失败', String(e?.message || e));
  }
  const text = await resp.text().catch(() => '');
  const status = resp.status;
  if ([301, 302, 303, 307, 308].includes(status)) throw new ApiError('登录状态已失效（被重定向）', `HTTP ${status} ${resp.headers.get('location') || ''}`);
  if (status === 401) throw new ApiError('登录状态已失效（401）', text.slice(0, 200));
  if (status === 403) throw new ApiError('被拒绝访问（403，可能触发风控/需要重新验证）', text.slice(0, 200));
  if (status >= 500) throw new ApiError(`服务端错误（HTTP ${status}）`, text.slice(0, 300));
  if (!text.trim()) throw new ApiError('接口返回空内容', `HTTP ${status}`);
  try { return JSON.parse(text); } catch { throw new ApiError('接口返回的不是 JSON（可能登录已失效或页面被重定向）', text.slice(0, 300)); }
}

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const localDate = (d = new Date()) => {
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return localDate(d); };

// ---------- 1. 书生·端砚 Intern InkStone ----------

const DISCOVERY_BASE = 'https://discovery.intern-ai.org.cn';

function normalizeWindow(key, w = {}) {
  const label = ({ '5h': '5 小时窗口', '7d': '7 天窗口' })[key] || key;
  return {
    key,
    label,
    enabled: w.enabled !== false,
    limit: num(w.limit_credits),
    used: num(w.used_credits),
    remaining: num(w.remaining_credits),
    next_recover_at: w.next_recover_at || '',
  };
}

export async function fetchDiscovery(cookies) {
  const jar = parseCookies(cookies);
  const token = jar['uaa-token'] || '';
  if (!token) return { ok: false, error: '缺少 uaa-token', hint: SITE_META.discovery.hint };
  const g = (p, params) => httpRequest(DISCOVERY_BASE, 'GET', p, { params, cookie: cookies, bearer: token });
  const start = daysAgo(29);
  const end = localDate();
  const settled = await Promise.allSettled([
    g('/api/tokenplan/v1/credits/balance').then(r => { if (r.code !== 0) throw new ApiError(`余额接口异常: ${r.msg}`, JSON.stringify(r).slice(0, 300)); return r.data || {}; }),
    g('/api/tokenplan/v1/usage/summary', { start_date: start, end_date: end }),
    g('/api/tokenplan/v1/credits/transactions', { start_date: start, end_date: end, page: 1, page_size: 10 }),
    g('/api/tokenplan/v1/users/validate'),
  ]);
  const [balR, useR, txR, userR] = settled;
  if (balR.status === 'rejected') {
    const e = balR.reason;
    if (!(e instanceof ApiError)) return { ok: false, error: String(e?.message || e) };
    const authFailed = /401|重定向|登录/.test(e.message);
    return { ok: false, error: e.message, hint: authFailed ? SITE_META.discovery.hint : (e.detail || '') };
  }
  const bdata = balR.value || {};
  const usage = {};
  const ud = useR.status === 'fulfilled' && useR.value?.code === 0 ? useR.value.data : null;
  if (ud) {
    const s = ud.summary || {};
    usage.start_date = ud.start_date;
    usage.end_date = ud.end_date;
    usage.total_tokens = Math.round(num(s.total_tokens));
    usage.request_count = Math.round(num(s.request_count));
    usage.consumed_credits = num(s.consumed_credits);
    usage.input_cached_tokens = Math.round(num(s.input_cached_tokens));
    usage.input_uncached_tokens = Math.round(num(s.input_uncached_tokens));
    usage.output_tokens = Math.round(num(s.output_tokens));
    usage.models = (s.model_credit_rank || []).map(m => ({ model: m.model || '', credits: num(m.credits) }));
    usage.daily = (ud.daily_usage || []).slice(0, 31).map(d => ({
      date: d.date || '', total_tokens: Math.round(num(d.total_tokens)), consumed_credits: num(d.consumed_credits), request_count: Math.round(num(d.request_count)),
    }));
  }
  const transactions = [];
  const td = txR.status === 'fulfilled' && txR.value?.code === 0 ? txR.value.data : null;
  if (td) {
    for (const item of td.items || []) {
      transactions.push({
        occurred_at: item.occurred_at || '',
        type_name: item.income_expense_type_name || '',
        delta: num(item.credit_delta),
        remark: item.remark || '',
        model: item.model || '',
        request_count: item.request_count || 0,
      });
    }
  }
  const vdata = userR.status === 'fulfilled' && userR.value?.code === 0 ? (userR.value.data || {}) : {};
  let phone = String(vdata.phone || '');
  if (phone.length === 11) phone = phone.slice(0, 3) + '****' + phone.slice(-4);
  const windows = Object.entries(bdata.usage_windows || {}).map(([k, v]) => normalizeWindow(k, v));
  return {
    ok: true,
    error: null,
    user: { phone, is_internal: Boolean(vdata.is_internal_user) },
    balance: {
      available_credits: num(bdata.available_credits),
      active_package_count: bdata.active_package_count || 0,
      rpm_limit: bdata.rpm_limit,
      tpm_limit: bdata.tpm_limit,
      calculated_at: bdata.calculated_at || '',
      windows,
    },
    usage,
    transactions,
    updated_at: Date.now(),
  };
}

// ---------- 2. 云知声 MaaS ----------

const MAAS_BASE = 'https://maas.unisound.com';
const MAAS_REMAIN_MODELS = ['u2-flash', 'u2-med', 'u2-radimed'];

function maasIsOk(body) {
  if (!body || typeof body !== 'object') return false;
  const code = body.errorCode ?? body.code ?? '0';
  return code === null || ['0', 'success', 'None', 'null', ''].includes(String(code));
}
function maasError(body) {
  if (!body || typeof body !== 'object') return '响应格式异常';
  return String(body.errorMsg || body.message || JSON.stringify(body));
}
function unwrapResult(body) {
  if (body && typeof body === 'object' && 'result' in body) return body.result;
  return body;
}

export async function fetchMaas(cookies) {
  if (!Object.keys(parseCookies(cookies)).length) return { ok: false, error: '未配置 Cookie', hint: SITE_META.maas.hint };
  const g = (p, params) => httpRequest(MAAS_BASE, 'GET', p, { params, cookie: cookies, timeout: 20000 });
  const start = daysAgo(6);
  const end = localDate();
  const jobs = [
    ['account', '/manager/account/info', undefined],
    ['subscription', '/manager/u-plan/subscription/current', undefined],
    ['token_plan_subscription', '/manager/token-plan/subscription/current', undefined],
    ['usage_hourly', '/manager/u-plan/usage/hourly', { startDate: start, endDate: end, page: 1, pageSize: 100 }],
    ...MAAS_REMAIN_MODELS.map(m => ['remain:' + m, '/manager/bd/users/remain', { model: m }]),
  ];
  const settled = await Promise.allSettled(jobs.map(([, p, params]) => g(p, params)));
  const sections = {};
  const payload = {};
  let lastError = null;
  jobs.forEach(([name], i) => {
    const r = settled[i];
    if (r.status === 'rejected') {
      const e = r.reason;
      sections[name] = { ok: false, error: e?.message || String(e) };
      payload[name] = null;
      if (!lastError) lastError = e;
    } else if (!maasIsOk(r.value)) {
      const msg = maasError(r.value);
      sections[name] = { ok: false, error: msg };
      payload[name] = null;
      if (!lastError) lastError = new ApiError(msg);
    } else {
      sections[name] = { ok: true, error: null };
      payload[name] = r.value;
    }
  });
  if (payload.account == null && payload.subscription == null && payload.usage_hourly == null) {
    const msg = lastError?.message || '无法获取数据';
    const hint = (msg.includes('登录') || /session|超时/i.test(msg)) ? SITE_META.maas.hint : '';
    return { ok: false, error: msg, hint, sections, updated_at: Date.now() };
  }
  const remain = [];
  for (const m of MAAS_REMAIN_MODELS) {
    const item = unwrapResult(payload['remain:' + m]);
    if (item && typeof item === 'object') remain.push({ model: item.model || m, remain: item.remain });
  }
  return {
    ok: true,
    error: null,
    account: unwrapResult(payload.account),
    subscription: unwrapResult(payload.subscription),
    token_plan_subscription: unwrapResult(payload.token_plan_subscription),
    remain,
    usage_hourly: unwrapResult(payload.usage_hourly),
    sections,
    updated_at: Date.now(),
  };
}

// ---------- 3. 七牛云 ----------

const QINIU_BASE = 'https://portal.qiniu.com';
const QINIU_HEADERS = { Referer: 'https://portal.qiniu.com/', Origin: 'https://portal.qiniu.com' };
const QINIU_STATUS = {
  RESPACK_STATUS_IN_USE: '使用中',
  RESPACK_STATUS_EXHAUSTED: '已用完',
  RESPACK_STATUS_EXPIRED: '已过期',
  RESPACK_STATUS_REVOKED: '已作废',
  RESPACK_STATUS_NOT_START: '未开始',
};

function qiniuUnixTs(v) {
  let ts = Math.floor(num(v));
  if (ts > 1e12) ts = Math.floor(ts / 1000);
  if (ts <= 0) return '';
  const d = new Date(ts * 1000);
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function qiniuIsOk(body) {
  if (!body || typeof body !== 'object') return false;
  const code = body.code;
  if (code === undefined || code === null) return true;
  return ['200', '0'].includes(String(code));
}
function qiniuError(body) {
  if (!body || typeof body !== 'object') return '响应格式异常';
  return `HTTP code ${body.code}: ${body.message || ''}`;
}
function normalizeRespack(record = {}) {
  const used = num(record.used_amount);
  const total = num(record.total_amount);
  return {
    name: record.respack_name || '',
    status: QINIU_STATUS[record.status] || record.status || '',
    in_use: record.status === 'RESPACK_STATUS_IN_USE',
    item_code: record.item_code || '',
    used,
    total,
    unit: record.respack_unit || '',
    quantity: record.quantity || '',
    start: qiniuUnixTs(record.expiration_start),
    end: qiniuUnixTs(record.expiration_end),
  };
}

export async function fetchQiniu(cookies) {
  if (!Object.keys(parseCookies(cookies)).length) return { ok: false, error: '未配置 Cookie', hint: SITE_META.qiniu.hint };
  const get = p => httpRequest(QINIU_BASE, 'GET', p, { cookie: cookies });
  const requests = [
    ['overview', () => get('/api/gaea/user/overview')],
    ['profile', () => get('/api/gaea/user/profile')],
    ['cost', () => get('/api/proxy/finance/portal/api/gaea/financial/costoverview')],
    ['respack', () => httpRequest(QINIU_BASE, 'POST', '/api/proxy/finance/janus/api/proxy/respack/v1/respack/list', { cookie: cookies, body: { page: 1, pageSize: 50 }, extraHeaders: QINIU_HEADERS })],
  ];
  const settled = await Promise.allSettled(requests.map(([, fn]) => fn()));
  const sections = {};
  const payload = {};
  let lastError = null;
  requests.forEach(([name], i) => {
    const r = settled[i];
    if (r.status === 'rejected') {
      sections[name] = { ok: false, error: r.reason?.message || String(r.reason) };
      payload[name] = null;
      if (!lastError) lastError = r.reason;
    } else if (!qiniuIsOk(r.value)) {
      const msg = qiniuError(r.value);
      sections[name] = { ok: false, error: msg };
      payload[name] = null;
      if (!lastError) lastError = new ApiError(msg);
    } else {
      sections[name] = { ok: true, error: null };
      payload[name] = r.value;
    }
  });
  if (payload.overview == null && payload.cost == null && payload.respack == null) {
    const msg = lastError?.message || '无法获取数据';
    const hint = /登录|unauthorized|会话|401/i.test(msg) ? SITE_META.qiniu.hint : '';
    return { ok: false, error: msg, hint, sections, updated_at: Date.now() };
  }
  const dataOf = body => (body && typeof body === 'object' && 'data' in body ? body.data : body) || {};
  const overview = dataOf(payload.overview);
  const profile = dataOf(payload.profile);
  const cost = dataOf(payload.cost);
  const respackData = dataOf(payload.respack);
  const respacks = (respackData.records || []).map(normalizeRespack);
  let mobile = String(overview.mobile || '');
  if (mobile.length === 11) mobile = mobile.slice(0, 3) + '****' + mobile.slice(-4);
  return {
    ok: true,
    error: null,
    user: {
      nickname: profile.nickname || overview.full_name || '',
      email: overview.email || '',
      mobile,
      uid: overview.uid,
    },
    balance: num(overview.balance),
    currency: overview.currency_type || 'CNY',
    cost: {
      balance: num(cost.balance),
      cost: num(cost.cost),
      coupon: num(cost.coupon),
      arrear_money: num(cost.arrear_money),
      all_undeduct_bills_money: num(cost.all_undeduct_bills_money),
      recharge_recommand: num(cost.recharge_recommand),
    },
    respacks,
    sections,
    updated_at: Date.now(),
  };
}

// ---------- 聚合与缓存 ----------

const FETCHERS = { discovery: fetchDiscovery, maas: fetchMaas, qiniu: fetchQiniu };
let cache = { at: 0, data: null };
let inflight = null;

async function runSite(key, site) {
  const started = Date.now();
  if (!site.enabled) return { ok: false, error: '已停用', updated_at: Date.now(), duration_ms: 0 };
  const fn = FETCHERS[key];
  if (!fn) return { ok: false, error: `没有 ${key} 的适配器`, duration_ms: 0 };
  try {
    const r = await fn(site.cookies || '');
    return { ...r, duration_ms: Date.now() - started };
  } catch (e) {
    return { ok: false, error: `适配器异常: ${e?.message || e}`, duration_ms: Date.now() - started };
  }
}

async function runAll(cfg) {
  const keys = Object.keys(cfg.sites);
  const results = await Promise.all(keys.map(k => runSite(k, cfg.sites[k])));
  const sites = {};
  keys.forEach((k, i) => {
    sites[k] = {
      label: cfg.sites[k].label,
      page_url: cfg.sites[k].page_url,
      hasCookies: Boolean(String(cfg.sites[k].cookies || '').trim()),
      data: results[i],
    };
  });
  return { ok: true, refresh_interval_seconds: cfg.refresh_interval_seconds, updated_at: Date.now(), sites };
}

/** 查询三家平台的剩余额度（结果缓存 60 秒；force=true 强制重新拉取） */
export async function getQuota({ force = false } = {}) {
  const cfg = loadConfig();
  if (!force && cache.data && Date.now() - cache.at < 60000) return { ...cache.data, cached: true };
  if (inflight && !force) return inflight;
  const p = runAll(cfg).then(d => {
    cache = { at: Date.now(), data: d };
    inflight = null;
    return { ...d, cached: false };
  }, e => { inflight = null; throw e; });
  inflight = p;
  return p;
}