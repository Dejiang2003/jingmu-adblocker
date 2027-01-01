import { RULESET_IDS } from './constants.js';

/** 把存储里的任意值整理成合法的设置对象。 */
export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rulesets = {};
  for (const id of RULESET_IDS) {
    rulesets[id] = src.rulesets && typeof src.rulesets === 'object' ? src.rulesets[id] !== false : true;
  }
  return {
    enabled: src.enabled !== false,
    rulesets,
    blockMedia: src.blockMedia === true,
  };
}

function positiveInt(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** 把存储里的任意值整理成统计对象。 */
export function normalizeStats(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    date: typeof src.date === 'string' ? src.date : '',
    network: positiveInt(src.network),
    cosmetic: positiveInt(src.cosmetic),
    totalNetwork: positiveInt(src.totalNetwork),
    totalCosmetic: positiveInt(src.totalCosmetic),
  };
}

/** 本地日期 YYYY-MM-DD（按用户所在时区）。 */
export function dateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 格式化数字（1234 -> 1,234）。 */
export function formatNumber(value) {
  const n = Number.isFinite(value) ? Math.floor(value) : 0;
  return n.toLocaleString('zh-CN');
}
