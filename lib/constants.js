/**
 * 净幕 · 共享常量
 * 浏览器扩展页面、Service Worker 与单元测试共用这一份定义。
 */

export const RULESET_IDS = Object.freeze(['ads', 'trackers', 'china']);

export const RULESET_META = Object.freeze({
  ads: {
    name: '通用广告网络',
    short: '广告网络',
    description: '拦截 DoubleClick、Criteo、Taboola 等主流广告投放与广告联盟域名。',
  },
  trackers: {
    name: '隐私追踪',
    short: '隐私追踪',
    description: '拦截网站分析、转化像素与行为追踪脚本，减少跨站画像。',
  },
  china: {
    name: '中文站点广告',
    short: '中文广告',
    description: '针对百度联盟、腾讯广点通、阿里妈妈等中文广告与统计服务的规则。',
  },
});

/**
 * 会被拦截的资源类型。
 * 故意不包含 main_frame：直接打开某个广告域名时不会得到一张空白页。
 */
export const SUBRESOURCE_TYPES = Object.freeze([
  'sub_frame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xmlhttprequest',
  'ping',
  'csp_report',
  'media',
  'websocket',
  'other',
]);

/** 放行规则覆盖全部资源类型。 */
export const ALL_RESOURCE_TYPES = Object.freeze(['main_frame', ...SUBRESOURCE_TYPES]);

/**
 * 动态规则 ID 分区（互不重叠，便于统计时区分「拦截」与「放行」）：
 *   1    – 999   ：站点白名单 allowAllRequests（最多 500 个）
 *   1000 – 3999  ：自定义放行规则
 *   10000 – 19999：自定义拦截规则
 */
export const RULE_ID = Object.freeze({
  allowlistStart: 1,
  allowlistEnd: 999,
  customAllowStart: 1000,
  customAllowEnd: 3999,
  customBlockStart: 10000,
  customBlockEnd: 19999,
});

export const MAX_ALLOWLIST_SITES = 500;
export const MAX_CUSTOM_RULES = 1500;
export const MAX_CUSTOM_RULE_LENGTH = 512;
export const MAX_CUSTOM_RULES_TEXT = 120000;
export const MAX_CUSTOM_COSMETIC_RULES = 300;
export const MAX_COSMETIC_SELECTOR_LENGTH = 300;

export const STORAGE = Object.freeze({
  settings: 'settings',
  allowlist: 'allowlist',
  customRulesText: 'customRulesText',
  customCosmetic: 'customCosmetic',
  stats: 'stats',
  tabStats: 'tabStats',
});

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  rulesets: Object.freeze({ ads: true, trackers: true, china: true }),
});

export const PICKER_MENU_ID = 'jingmu-pick-element';
