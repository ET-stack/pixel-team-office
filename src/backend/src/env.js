// 零依赖加载项目根目录 .env（Node 14 兼容）：
//   · NAME=VALUE，# 开头为注释，值可用单/双引号包裹
//   · 已存在的环境变量不会被覆盖；空值跳过，便于沿用默认值或 ~/.claude/settings.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// src/backend/src → 项目根目录（向上三级）
export const ROOT = path.resolve(__dirname, '../../..');

export function loadDotEnv(file = path.join(ROOT, '.env')) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i <= 0) continue;
    const key = s.slice(0, i).trim();
    let val = s.slice(i + 1).trim();
    if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
      val = val.slice(1, -1);
    }
    if (val === '' || process.env[key] !== undefined) continue;
    process.env[key] = val;
  }
}

loadDotEnv();