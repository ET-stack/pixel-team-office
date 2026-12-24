// 配置读取：
//   · config/config.json（本地私有，已 gitignore）覆盖 config/config.example.json（默认值，可提交）
//   · config/models.json 只保存模型名称与默认参数（可提交）
import './env.js';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './env.js';

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
function isObject(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = isObject(v) && isObject(out[k]) ? merge(out[k], v) : v;
  }
  return out;
}

const CONFIG_DEFAULTS = {
  server: { port: 7900, host: '127.0.0.1' },
  gateway: { url: 'http://127.0.0.1:7865' },
  modelsFile: 'config/models.json',
};

const CONFIG_EXAMPLE = readJson(path.join(ROOT, 'config', 'config.example.json'));
const CONFIG_LOCAL = readJson(path.join(ROOT, 'config', 'config.json'));
export const CONFIG = merge(merge(CONFIG_DEFAULTS, CONFIG_EXAMPLE), CONFIG_LOCAL);

const MODEL_DEFAULTS = {
  defaultModel: 'intern/deepseek-v4.1-flash-1017',
  freeChain: ['intern/deepseek-v4.1-flash-1017', 'intern/qwen3.8-27b', 'qiniu/deepseek-v4.1-flash', 'unisound/u2-flash', 'intern/Sage-A1.5'],
  localFallback: ['deepseek-v4.1-flash'],
  params: { temperature: 0.7, maxTokens: 2048 },
};

const modelsFile = path.isAbsolute(CONFIG.modelsFile) ? CONFIG.modelsFile : path.join(ROOT, CONFIG.modelsFile);
export const MODELS = merge(MODEL_DEFAULTS, readJson(modelsFile));