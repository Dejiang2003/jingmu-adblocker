/**
 * 净幕 · MV3 Service Worker
 *
 * 负责：
 *   - 通过 declarativeNetRequest 同步静态规则集与动态规则（白名单 / 自定义规则）
 *   - 监听 onRuleMatchedDebug 统计拦截数量与来源域名（按标签页、按天）
 *   - 处理弹窗与设置页发来的消息
 *   - 注册右键菜单「拾取并隐藏页面元素」
 */
import {
  RULESET_IDS,
  RULE_ID,
  STORAGE,
  MAX_ALLOWLIST_SITES,
  MAX_CUSTOM_RULES_TEXT,
  MAX_CUSTOM_COSMETIC_RULES,
  MAX_COSMETIC_SELECTOR_LENGTH,
  PICKER_MENU_ID,
} from './lib/constants.js';
import { normalizeSettings, normalizeStats, dateKey } from './lib/settings.js';
import { normalizeSite } from './lib/site.js';
import {
  parseCustomRules,
  buildCustomDnrRules,
  buildAllowlistRules,
  buildMediaBlockRules,
} from './lib/custom-rules.js';

const dnr = chrome.declarativeNetRequest;
const MAX_HOSTS_PER_TAB = 8;

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

const ready = initialize();
ready.catch((err) => console.error('[净幕] 初始化失败', err));

async function initialize() {
  await ensureDefaults();
  await hydrateStats();
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#0E695B' });
  } catch {
    /* 忽略 */
  }
}

function defaultSettings() {
  return normalizeSettings(null);
}

async function ensureDefaults() {
  const stored = await chrome.storage.local.get([
    STORAGE.settings,
    STORAGE.allowlist,
    STORAGE.customRulesText,
    STORAGE.customCosmetic,
  ]);
  const updates = {};
  if (!stored[STORAGE.settings] || typeof stored[STORAGE.settings] !== 'object') {
    updates[STORAGE.settings] = defaultSettings();
  }
  if (!Array.isArray(stored[STORAGE.allowlist])) {
    updates[STORAGE.allowlist] = [];
  }
  if (typeof stored[STORAGE.customRulesText] !== 'string') {
    updates[STORAGE.customRulesText] = '';
  }
  if (!Array.isArray(stored[STORAGE.customCosmetic])) {
    updates[STORAGE.customCosmetic] = [];
  }
  if (Object.keys(updates).length) {
    await chrome.storage.local.set(updates);
  }
}

/* ------------------------------------------------------------------ */
/* 统计                                                                */
/* ------------------------------------------------------------------ */

let statsCache = null;
let tabStatsCache = null;
let statsHydrated = false;
let statsDirty = false;
let tabsDirty = false;
let flushTimer = null;
let badgeTabs = new Set();

function positiveInt(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function normalizeTabStats(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const hosts = {};
  if (src.hosts && typeof src.hosts === 'object') {
    for (const [host, count] of Object.entries(src.hosts)) {
      const c = positiveInt(count);
      if (c > 0 && typeof host === 'string' && host.length > 0 && host.length <= 253) {
        hosts[host] = c;
      }
    }
  }
  return {
    network: positiveInt(src.network),
    cosmetic: positiveInt(src.cosmetic),
    hosts,
  };
}

async function hydrateStats() {
  const [local, session] = await Promise.all([
    chrome.storage.local.get(STORAGE.stats),
    chrome.storage.session.get(STORAGE.tabStats),
  ]);

  const today = dateKey();
  const stats = normalizeStats(local[STORAGE.stats]);
  if (!stats.date) {
    stats.date = today;
  } else if (stats.date !== today) {
    stats.date = today;
    stats.network = 0;
    stats.cosmetic = 0;
  }
  statsCache = stats;

  const rawTabs = session[STORAGE.tabStats];
  tabStatsCache = {};
  if (rawTabs && typeof rawTabs === 'object') {
    for (const [key, value] of Object.entries(rawTabs)) {
      const id = Number(key);
      if (Number.isInteger(id) && id >= 0 && value && typeof value === 'object') {
        tabStatsCache[id] = normalizeTabStats(value);
      }
    }
  }
  statsHydrated = true;
}

function rollStatsDate() {
  if (!statsCache) return;
  const today = dateKey();
  if (statsCache.date !== today) {
    statsCache.date = today;
    statsCache.network = 0;
    statsCache.cosmetic = 0;
    statsDirty = true;
  }
}

function getTabStats(tabId) {
  if (!tabStatsCache[tabId]) {
    tabStatsCache[tabId] = { network: 0, cosmetic: 0, hosts: {} };
  }
  return tabStatsCache[tabId];
}

function trimHosts(tabStats) {
  const keys = Object.keys(tabStats.hosts);
  if (keys.length <= MAX_HOSTS_PER_TAB) return;
  keys.sort((a, b) => tabStats.hosts[b] - tabStats.hosts[a]);
  for (const key of keys.slice(MAX_HOSTS_PER_TAB)) delete tabStats.hosts[key];
}

function recordNetwork(tabId, host) {
  if (!statsHydrated) return;
  rollStatsDate();
  statsCache.network += 1;
  statsCache.totalNetwork += 1;
  statsDirty = true;

  if (Number.isInteger(tabId) && tabId >= 0) {
    const tab = getTabStats(tabId);
    tab.network += 1;
    if (host) {
      tab.hosts[host] = (tab.hosts[host] || 0) + 1;
      trimHosts(tab);
    }
    tabsDirty = true;
    badgeTabs.add(tabId);
  }
  scheduleFlush();
}

function recordCosmetic(tabId, count) {
  const amount = positiveInt(count);
  if (!statsHydrated || amount <= 0) return;
  rollStatsDate();
  statsCache.cosmetic += amount;
  statsCache.totalCosmetic += amount;
  statsDirty = true;

  if (Number.isInteger(tabId) && tabId >= 0) {
    const tab = getTabStats(tabId);
    tab.cosmetic += amount;
    tabsDirty = true;
    badgeTabs.add(tabId);
  }
  scheduleFlush();
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushStats().catch((err) => console.warn('[净幕] 保存统计失败', err));
  }, 350);
}

async function updateBadge(tabId) {
  const tab = tabStatsCache ? tabStatsCache[tabId] : null;
  const total = tab ? tab.network + tab.cosmetic : 0;
  try {
    await chrome.action.setBadgeText({
      tabId,
      text: total > 0 ? (total > 99 ? '99+' : String(total)) : '',
    });
  } catch {
    /* 标签页可能已经关闭 */
  }
}

async function flushStats() {
  if (!statsHydrated) return;
  const jobs = [];

  if (statsDirty) {
    statsDirty = false;
    jobs.push(chrome.storage.local.set({ [STORAGE.stats]: { ...statsCache } }));
  }

  if (tabsDirty) {
    tabsDirty = false;
    const snapshot = {};
    for (const [id, tab] of Object.entries(tabStatsCache)) {
      snapshot[id] = {
        network: tab.network,
        cosmetic: tab.cosmetic,
        hosts: { ...tab.hosts },
      };
    }
    jobs.push(chrome.storage.session.set({ [STORAGE.tabStats]: snapshot }));
  }

  if (badgeTabs.size) {
    const ids = [...badgeTabs];
    badgeTabs = new Set();
    for (const id of ids) jobs.push(updateBadge(id));
  }

  if (!jobs.length) return;
  const results = await Promise.allSettled(jobs);
  for (const result of results) {
    if (result.status === 'rejected') {
      console.warn('[净幕] 统计写入失败', result.reason);
    }
  }
}

function clearAllTabStats() {
  if (!tabStatsCache) return;
  const ids = Object.keys(tabStatsCache).map(Number).filter(Number.isInteger);
  if (!ids.length) return;
  tabStatsCache = {};
  tabsDirty = true;
  for (const id of ids) badgeTabs.add(id);
  scheduleFlush();
}

function resetTabForNavigation(tabId) {
  if (!tabStatsCache) return;
  if (Object.prototype.hasOwnProperty.call(tabStatsCache, tabId)) {
    delete tabStatsCache[tabId];
    tabsDirty = true;
    badgeTabs.add(tabId);
    scheduleFlush();
  }
}

function hostFromUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.+$/, '');
    return host.startsWith('www.') ? host.slice(4) : host;
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ */
/* 拦截统计（仅未打包扩展可用 onRuleMatchedDebug）                     */
/* ------------------------------------------------------------------ */

if (dnr.onRuleMatchedDebug) {
  dnr.onRuleMatchedDebug.addListener((info) => {
    handleRuleMatched(info).catch((err) => console.warn('[净幕] 统计拦截失败', err));
  });
}

async function handleRuleMatched(info) {
  if (!info || !info.rule || !info.request) return;
  await ready;

  const rulesetId = info.rule.rulesetId;
  const ruleId = Number(info.rule.ruleId);

  // 只有静态规则集、「自定义拦截」与「屏蔽图片与视频」ID 段计入拦截；
  // 白名单 / 自定义放行不计入。
  const isStaticBlock = RULESET_IDS.includes(rulesetId);
  const isCustomBlock =
    !isStaticBlock &&
    Number.isInteger(ruleId) &&
    ruleId >= RULE_ID.customBlockStart &&
    ruleId <= RULE_ID.customBlockEnd;
  const isMediaBlock =
    !isStaticBlock &&
    !isCustomBlock &&
    Number.isInteger(ruleId) &&
    ruleId >= RULE_ID.mediaBlockStart &&
    ruleId <= RULE_ID.mediaBlockEnd;

  if (!isStaticBlock && !isCustomBlock && !isMediaBlock) return;

  const request = info.request;
  const tabId = Number.isInteger(info.tabId)
    ? info.tabId
    : Number.isInteger(request.tabId)
      ? request.tabId
      : -1;

  recordNetwork(tabId, hostFromUrl(request.url));
}

/* ------------------------------------------------------------------ */
/* 规则同步                                                            */
/* ------------------------------------------------------------------ */

let syncChain = Promise.resolve();

/** 串行执行规则同步，避免连续点击开关时互相覆盖。 */
function syncRules() {
  const run = () => syncRulesNow();
  const next = syncChain.then(run, run);
  syncChain = next.catch(() => {});
  return next;
}

function sanitizeAllowlist(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    const site = normalizeSite(item);
    if (site && !out.includes(site)) out.push(site);
    if (out.length >= MAX_ALLOWLIST_SITES) break;
  }
  return out;
}

function sanitizeSelector(value) {
  if (typeof value !== 'string') return null;
  const selector = value.trim();
  if (!selector || selector.length > MAX_COSMETIC_SELECTOR_LENGTH) return null;
  if (/[{}\u0000-\u001f\u007f;@]/.test(selector)) return null;
  if (selector.includes('</')) return null;
  if (/^(?:html|body|:root|\*)$/i.test(selector)) return null;
  return selector;
}

function sanitizeCosmeticList(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const selector = sanitizeSelector(item.selector);
    const host = normalizeSite(item.host);
    if (!selector || !host) continue;
    const key = `${host}\u0000${selector}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID(),
      host,
      selector,
      createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
    });
    if (out.length >= MAX_CUSTOM_COSMETIC_RULES) break;
  }
  return out;
}

async function readState() {
  const data = await chrome.storage.local.get([
    STORAGE.settings,
    STORAGE.allowlist,
    STORAGE.customRulesText,
    STORAGE.customCosmetic,
  ]);
  return {
    settings: normalizeSettings(data[STORAGE.settings]),
    allowlist: sanitizeAllowlist(data[STORAGE.allowlist]),
    customRulesText: typeof data[STORAGE.customRulesText] === 'string' ? data[STORAGE.customRulesText] : '',
    customCosmetic: sanitizeCosmeticList(data[STORAGE.customCosmetic]),
  };
}

async function syncRulesNow() {
  const data = await chrome.storage.local.get([
    STORAGE.settings,
    STORAGE.allowlist,
    STORAGE.customRulesText,
  ]);
  const settings = normalizeSettings(data[STORAGE.settings]);
  const allowlist = sanitizeAllowlist(data[STORAGE.allowlist]);
  const rulesText = typeof data[STORAGE.customRulesText] === 'string' ? data[STORAGE.customRulesText] : '';

  // 1) 静态规则集开关
  const allIds = [...RULESET_IDS];
  const wantEnabled = settings.enabled ? allIds.filter((id) => settings.rulesets[id]) : [];
  const wantDisabled = allIds.filter((id) => !wantEnabled.includes(id));

  const currentlyEnabled = await dnr.getEnabledRulesets();
  const enableRulesetIds = wantEnabled.filter((id) => !currentlyEnabled.includes(id));
  const disableRulesetIds = wantDisabled.filter((id) => currentlyEnabled.includes(id));
  if (enableRulesetIds.length || disableRulesetIds.length) {
    await dnr.updateEnabledRulesets({ enableRulesetIds, disableRulesetIds });
  }

  // 2) 动态规则：站点白名单 + 自定义规则（总开关关闭时清空）
  const existing = await dnr.getDynamicRules();
  const removeRuleIds = existing.map((rule) => rule.id);
  const addRules = [];

  if (settings.enabled) {
    addRules.push(...buildAllowlistRules(allowlist));
    const parsed = parseCustomRules(rulesText);
    addRules.push(...buildCustomDnrRules(parsed.entries));
    if (settings.blockMedia) addRules.push(...buildMediaBlockRules());
  }

  if (removeRuleIds.length || addRules.length) {
    await dnr.updateDynamicRules({ removeRuleIds, addRules });
  }

  return { staticRulesets: wantEnabled, dynamicRuleCount: addRules.length };
}

/** 更新一个存储键；若规则同步失败则回滚，保证存储与 DNR 状态一致。 */
async function commitAndSync(key, value) {
  const previous = (await chrome.storage.local.get(key))[key];
  await chrome.storage.local.set({ [key]: value });
  try {
    return await syncRules();
  } catch (err) {
    try {
      await chrome.storage.local.set({ [key]: previous === undefined ? null : previous });
      await syncRules();
    } catch {
      /* 回滚失败时保留原始错误 */
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* 右键菜单                                                            */
/* ------------------------------------------------------------------ */

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      {
        id: PICKER_MENU_ID,
        title: '净幕：拾取并隐藏页面元素',
        contexts: ['page', 'frame'],
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });
}

/* ------------------------------------------------------------------ */
/* 生命周期                                                            */
/* ------------------------------------------------------------------ */

chrome.runtime.onInstalled.addListener(() => {
  setupMenus();
  ready
    .then(() => syncRules())
    .catch((err) => console.error('[净幕] 同步规则失败', err));
});

chrome.runtime.onStartup.addListener(() => {
  setupMenus();
  ready
    .then(() => syncRules())
    .catch((err) => console.error('[净幕] 同步规则失败', err));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== 'loading') return;
  ready
    .then(() => resetTabForNavigation(tabId))
    .catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  ready
    .then(() => {
      if (tabStatsCache && Object.prototype.hasOwnProperty.call(tabStatsCache, tabId)) {
        delete tabStatsCache[tabId];
        tabsDirty = true;
        scheduleFlush();
      }
      badgeTabs.delete(tabId);
    })
    .catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== PICKER_MENU_ID || !tab || !Number.isInteger(tab.id)) return;
  const frameId = Number.isInteger(info.frameId) ? info.frameId : 0;
  chrome.tabs.sendMessage(tab.id, { type: 'START_PICKER' }, { frameId }).catch(() => {});
});

/* ------------------------------------------------------------------ */
/* 消息处理                                                            */
/* ------------------------------------------------------------------ */

async function handleGetOverview() {
  await ready;
  rollStatsDate();
  scheduleFlush();
  const state = await readState();
  return {
    ok: true,
    ...state,
    stats: { ...statsCache },
    version: chrome.runtime.getManifest().version,
  };
}

async function handleGetTabStats(message) {
  await ready;
  rollStatsDate();
  scheduleFlush();
  const tabId = Number(message.tabId);
  const tab = Number.isInteger(tabId) && tabId >= 0 && tabStatsCache[tabId] ? tabStatsCache[tabId] : null;
  const hosts = tab
    ? Object.entries(tab.hosts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([host, count]) => ({ host, count }))
    : [];

  return {
    ok: true,
    tab: {
      network: tab ? tab.network : 0,
      cosmetic: tab ? tab.cosmetic : 0,
      hosts,
    },
    stats: {
      date: statsCache.date,
      network: statsCache.network,
      cosmetic: statsCache.cosmetic,
      totalNetwork: statsCache.totalNetwork,
      totalCosmetic: statsCache.totalCosmetic,
    },
  };
}

async function handleSetEnabled(message) {
  const enabled = Boolean(message.enabled);
  const state = await readState();
  const next = { ...state.settings, enabled };
  const sync = await commitAndSync(STORAGE.settings, next);
  if (!enabled) clearAllTabStats();
  return { ok: true, settings: next, sync };
}

async function handleSetRuleset(message) {
  const id = message.ruleset;
  if (!RULESET_IDS.includes(id)) {
    return { ok: false, error: '未知的规则分类' };
  }
  const state = await readState();
  const next = {
    ...state.settings,
    rulesets: { ...state.settings.rulesets, [id]: Boolean(message.enabled) },
  };
  const sync = await commitAndSync(STORAGE.settings, next);
  return { ok: true, settings: next, sync };
}

async function handleSetBlockMedia(message) {
  const state = await readState();
  const next = {
    ...state.settings,
    blockMedia: Boolean(message.enabled),
  };
  const sync = await commitAndSync(STORAGE.settings, next);
  return { ok: true, settings: next, sync };
}

async function handleAddAllowlist(message) {
  const site = normalizeSite(message.site);
  if (!site) {
    return { ok: false, error: '请输入有效的网站域名，例如 example.com' };
  }
  const state = await readState();
  if (!state.allowlist.includes(site)) {
    if (state.allowlist.length >= MAX_ALLOWLIST_SITES) {
      return { ok: false, error: `站点白名单最多保存 ${MAX_ALLOWLIST_SITES} 个站点` };
    }
    state.allowlist.push(site);
    await commitAndSync(STORAGE.allowlist, state.allowlist);
  }
  return { ok: true, site, allowlist: state.allowlist };
}

async function handleRemoveAllowlist(message) {
  const state = await readState();
  const site = normalizeSite(message.site);
  const next = site ? state.allowlist.filter((item) => item !== site) : state.allowlist;
  if (next.length !== state.allowlist.length) {
    await commitAndSync(STORAGE.allowlist, next);
  }
  return { ok: true, allowlist: next };
}

async function handleSaveCustomRules(message) {
  const text = typeof message.text === 'string' ? message.text : '';
  if (text.length > MAX_CUSTOM_RULES_TEXT) {
    return { ok: false, error: `规则文本过长（上限 ${MAX_CUSTOM_RULES_TEXT} 字符）` };
  }
  const parsed = parseCustomRules(text);
  if (parsed.errors.length) {
    return { ok: false, error: '规则中存在错误，未保存', errors: parsed.errors };
  }
  const sync = await commitAndSync(STORAGE.customRulesText, text);
  const blocks = parsed.entries.filter((entry) => entry.action === 'block').length;
  const allows = parsed.entries.filter((entry) => entry.action === 'allow').length;
  return {
    ok: true,
    customRulesText: text,
    counts: { blocks, allows, total: blocks + allows },
    sync,
  };
}

async function handleAddCosmeticRule(message, sender) {
  const selector = sanitizeSelector(message.selector);
  if (!selector) {
    return { ok: false, error: '无法生成有效的元素选择器，请换一个元素重试' };
  }

  const host = normalizeSite(message.host);
  let senderHost = null;
  if (sender && typeof sender.url === 'string') {
    senderHost = normalizeSite(sender.url);
  }
  if (!host || !senderHost || host !== senderHost) {
    return { ok: false, error: '无法确认页面来源，规则未保存' };
  }

  const state = await readState();
  const list = state.customCosmetic.slice();
  let rule = list.find((item) => item.host === host && item.selector === selector);

  if (!rule) {
    if (list.length >= MAX_CUSTOM_COSMETIC_RULES) {
      return { ok: false, error: `元素隐藏规则最多保存 ${MAX_CUSTOM_COSMETIC_RULES} 条` };
    }
    rule = {
      id: crypto.randomUUID(),
      host,
      selector,
      createdAt: Date.now(),
    };
    list.push(rule);
    await chrome.storage.local.set({ [STORAGE.customCosmetic]: list });
  }

  if (sender && sender.tab && Number.isInteger(sender.tab.id)) {
    recordCosmetic(sender.tab.id, 1);
  }
  return { ok: true, rule };
}

async function handleRemoveCosmeticRule(message) {
  const id = typeof message.id === 'string' ? message.id : '';
  const state = await readState();
  const next = state.customCosmetic.filter((item) => item.id !== id);
  if (next.length !== state.customCosmetic.length) {
    await chrome.storage.local.set({ [STORAGE.customCosmetic]: next });
  }
  return { ok: true, customCosmetic: next };
}

async function handleCosmeticHidden(message, sender) {
  if (!sender || !sender.tab || !Number.isInteger(sender.tab.id)) {
    return { ok: true, ignored: true };
  }
  const count = Math.min(1000, positiveInt(message.count));
  if (count > 0) recordCosmetic(sender.tab.id, count);
  return { ok: true };
}

async function handleResetStats() {
  await ready;
  statsCache = { date: dateKey(), network: 0, cosmetic: 0, totalNetwork: 0, totalCosmetic: 0 };
  const ids = Object.keys(tabStatsCache || {}).map(Number).filter(Number.isInteger);
  tabStatsCache = {};
  for (const id of ids) badgeTabs.add(id);
  statsDirty = true;
  tabsDirty = true;
  scheduleFlush();
  await flushStats();
  return { ok: true, stats: { ...statsCache } };
}

const handlers = {
  GET_OVERVIEW: handleGetOverview,
  GET_TAB_STATS: handleGetTabStats,
  SET_ENABLED: handleSetEnabled,
  SET_RULESET: handleSetRuleset,
  SET_BLOCK_MEDIA: handleSetBlockMedia,
  ADD_ALLOWLIST: handleAddAllowlist,
  REMOVE_ALLOWLIST: handleRemoveAllowlist,
  SAVE_CUSTOM_RULES: handleSaveCustomRules,
  ADD_COSMETIC_RULE: handleAddCosmeticRule,
  REMOVE_COSMETIC_RULE: handleRemoveCosmeticRule,
  COSMETIC_HIDDEN: handleCosmeticHidden,
  RESET_STATS: handleResetStats,
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;
  const handler = handlers[message.type];
  if (!handler) return false;

  ready
    .then(() => handler(message, sender))
    .then((result) => sendResponse(result))
    .catch((err) => {
      console.error(`[净幕] 处理消息 ${message.type} 失败`, err);
      sendResponse({ ok: false, error: (err && err.message) || String(err) });
    });
  return true;
});
