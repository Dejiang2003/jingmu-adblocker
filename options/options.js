import { STORAGE, RULESET_IDS, RULESET_META } from '../lib/constants.js';
import { normalizeSettings, normalizeStats, formatNumber } from '../lib/settings.js';
import { normalizeSite } from '../lib/site.js';
import { parseCustomRules } from '../lib/custom-rules.js';

const $ = (id) => document.getElementById(id);

const els = {
  sideVersion: $('side-version'),
  footVersion: $('foot-version'),
  headPill: $('head-pill'),
  headPillText: $('head-pill-text'),
  masterToggle: $('master-toggle'),
  masterTag: $('master-tag'),
  blockMediaToggle: $('block-media-toggle'),
  blockMediaTag: $('block-media-tag'),
  rulesetInputs: Array.from(document.querySelectorAll('[data-ruleset-toggle]')),
  countBadges: Array.from(document.querySelectorAll('[data-count-for]')),
  allowlistForm: $('allowlist-form'),
  allowlistInput: $('allowlist-input'),
  allowlistAddBtn: $('allowlist-add-btn'),
  allowlistHint: $('allowlist-hint'),
  allowlistCount: $('allowlist-count'),
  allowlistList: $('allowlist-list'),
  allowlistEmpty: $('allowlist-empty'),
  rulesInput: $('rules-input'),
  rulesDiag: $('rules-diag'),
  rulesDiagText: $('rules-diag-text'),
  rulesErrors: $('rules-errors'),
  rulesSaveBtn: $('rules-save-btn'),
  rulesResetBtn: $('rules-reset-btn'),
  cosmeticCount: $('cosmetic-count'),
  cosmeticList: $('cosmetic-list'),
  cosmeticEmpty: $('cosmetic-empty'),
  statTodayNetwork: $('stat-today-network'),
  statTodayCosmetic: $('stat-today-cosmetic'),
  statTodayTotal: $('stat-today-total'),
  statAllTotal: $('stat-all-total'),
  resetStatsBtn: $('reset-stats-btn'),
  toast: $('toast'),
};

const SVG_GLOBE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M3 12h18M12 3c2.6 2.6 4 5.7 4 9s-1.4 6.4-4 9c-2.6-2.6-4-5.7-4-9s1.4-6.4 4-9Z"></path></svg>';
const SVG_TRASH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4.5h6V7M7 7l.8 12.2A1.8 1.8 0 0 0 9.6 21h4.8a1.8 1.8 0 0 0 1.8-1.8L17 7M10 11v6M14 11v6"></path></svg>';

const DEFAULT_ALLOWLIST_HINT = '可以直接粘贴完整网址，会自动提取域名，并忽略开头的 www。';
const RESET_STATS_TEXT = '清空统计';
const RESET_STATS_CONFIRM_TEXT = '再次点击确认清空';

const state = {
  loaded: false,
  settingsBusy: false,
  allowlistBusy: false,
  rulesBusy: false,
  settings: normalizeSettings(null),
  allowlist: [],
  customRulesText: '',
  savedRulesText: '',
  customCosmetic: [],
  stats: normalizeStats(null),
  ruleCounts: {},
  resetArmed: false,
  resetTimer: null,
  toastTimer: null,
};

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function showToast(text, tone = 'ok') {
  els.toast.textContent = text;
  els.toast.dataset.tone = tone;
  els.toast.classList.add('is-visible');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    state.toastTimer = null;
    els.toast.classList.remove('is-visible');
  }, 2600);
}

async function send(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result) throw new Error('后台没有响应，请重试');
  return result;
}

function sanitizeAllowlist(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    const site = normalizeSite(item);
    if (site && !out.includes(site)) out.push(site);
  }
  return out;
}

function normalizeCosmetic(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item) =>
      item &&
      typeof item === 'object' &&
      typeof item.id === 'string' &&
      typeof item.host === 'string' &&
      typeof item.selector === 'string'
  );
}

/* ------------------------------------------------------------------ */
/* 防护设置                                                            */
/* ------------------------------------------------------------------ */

function syncSettingsDisabled() {
  const locked = state.settingsBusy || !state.loaded;
  els.masterToggle.disabled = locked;
  els.blockMediaToggle.disabled = locked;
  for (const input of els.rulesetInputs) input.disabled = locked;
}

function renderSettings() {
  const enabled = state.settings.enabled !== false;
  els.masterToggle.checked = enabled;
  els.masterTag.textContent = enabled ? '已开启' : '已暂停';
  els.masterTag.dataset.tone = enabled ? 'ok' : 'off';
  els.headPill.dataset.tone = enabled ? 'ok' : 'warn';
  els.headPillText.textContent = enabled ? '防护已开启' : '防护已暂停';

  const blockMedia = state.settings.blockMedia === true;
  els.blockMediaToggle.checked = blockMedia;
  els.blockMediaTag.textContent = blockMedia ? '已开启' : '已关闭';
  els.blockMediaTag.dataset.tone = blockMedia ? 'ok' : 'off';

  for (const input of els.rulesetInputs) {
    const id = input.dataset.rulesetToggle;
    input.checked = state.settings.rulesets[id] !== false;
  }
  syncSettingsDisabled();
}

function renderRuleCounts() {
  for (const badge of els.countBadges) {
    const id = badge.dataset.countFor;
    const count = state.ruleCounts[id];
    badge.textContent = Number.isFinite(count)
      ? `${formatNumber(count)} 条规则`
      : state.loaded
        ? '规则数量不可用'
        : '规则数量读取中…';
  }
}

async function handleMasterChange() {
  if (state.settingsBusy || !state.loaded) {
    renderSettings();
    return;
  }
  const desired = els.masterToggle.checked;
  state.settingsBusy = true;
  syncSettingsDisabled();
  try {
    const result = await send({ type: 'SET_ENABLED', enabled: desired });
    if (!result.ok) throw new Error(result.error || '操作失败');
    state.settings = normalizeSettings(result.settings);
    showToast(desired ? '广告拦截已开启' : '广告拦截已暂停');
  } catch (err) {
    showToast((err && err.message) || '操作失败，请重试', 'error');
  } finally {
    state.settingsBusy = false;
    renderSettings();
  }
}

async function handleBlockMediaChange() {
  if (state.settingsBusy || !state.loaded) {
    renderSettings();
    return;
  }
  const desired = els.blockMediaToggle.checked;
  state.settingsBusy = true;
  syncSettingsDisabled();
  try {
    const result = await send({ type: 'SET_BLOCK_MEDIA', enabled: desired });
    if (!result.ok) throw new Error(result.error || '操作失败');
    state.settings = normalizeSettings(result.settings);
    showToast(desired ? '已开启图片与视频屏蔽，刷新页面后效果更完整' : '已关闭图片与视频屏蔽');
  } catch (err) {
    showToast((err && err.message) || '操作失败，请重试', 'error');
  } finally {
    state.settingsBusy = false;
    renderSettings();
  }
}

async function handleRulesetChange(event) {
  const input = event.currentTarget;
  const id = input.dataset.rulesetToggle;
  if (!RULESET_IDS.includes(id) || !state.loaded) {
    renderSettings();
    return;
  }
  if (state.settingsBusy) {
    renderSettings();
    return;
  }

  const desired = input.checked;
  state.settingsBusy = true;
  syncSettingsDisabled();
  try {
    const result = await send({ type: 'SET_RULESET', ruleset: id, enabled: desired });
    if (!result.ok) throw new Error(result.error || '操作失败');
    state.settings = normalizeSettings(result.settings);
    showToast(`${RULESET_META[id].name}已${desired ? '开启' : '关闭'}`);
  } catch (err) {
    showToast((err && err.message) || '操作失败，请重试', 'error');
  } finally {
    state.settingsBusy = false;
    renderSettings();
  }
}

/* ------------------------------------------------------------------ */
/* 站点白名单                                                          */
/* ------------------------------------------------------------------ */

function setAllowlistHint(text, isError) {
  els.allowlistHint.textContent = text;
  els.allowlistHint.classList.toggle('is-error', Boolean(isError));
}

function renderAllowlist() {
  const list = state.allowlist;
  els.allowlistCount.textContent = `${formatNumber(list.length)} 个站点`;
  els.allowlistList.replaceChildren();

  const isEmpty = list.length === 0;
  els.allowlistList.hidden = isEmpty;
  els.allowlistEmpty.hidden = !isEmpty;
  if (isEmpty) return;

  for (const site of list) {
    const li = document.createElement('li');
    li.className = 'site-item';

    const icon = document.createElement('span');
    icon.className = 'site-item-icon';
    icon.innerHTML = SVG_GLOBE;

    const name = document.createElement('span');
    name.className = 'site-item-name';
    name.textContent = site;
    name.title = site;

    const meta = document.createElement('span');
    meta.className = 'site-item-meta';
    meta.textContent = '已放行 · 含子域名';

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-btn';
    remove.title = `移除 ${site}`;
    remove.setAttribute('aria-label', `从白名单移除 ${site}`);
    remove.innerHTML = SVG_TRASH;
    remove.addEventListener('click', () => void removeAllowlist(site, remove));

    li.append(icon, name, meta, remove);
    els.allowlistList.append(li);
  }
}

async function addAllowlist(event) {
  event.preventDefault();
  if (!state.loaded || state.allowlistBusy) return;

  const raw = els.allowlistInput.value.trim();
  if (!raw) {
    setAllowlistHint('请输入要放行的网站域名。', true);
    els.allowlistInput.focus();
    return;
  }

  const site = normalizeSite(raw);
  if (!site) {
    setAllowlistHint('无法识别这个地址，请输入类似 example.com 的网站域名。', true);
    els.allowlistInput.focus();
    return;
  }
  if (state.allowlist.includes(site)) {
    setAllowlistHint(`${site} 已经在白名单中了。`, true);
    return;
  }

  state.allowlistBusy = true;
  els.allowlistAddBtn.disabled = true;
  try {
    const result = await send({ type: 'ADD_ALLOWLIST', site });
    if (!result.ok) throw new Error(result.error || '添加失败');
    state.allowlist = sanitizeAllowlist(result.allowlist);
    els.allowlistInput.value = '';
    setAllowlistHint(DEFAULT_ALLOWLIST_HINT, false);
    renderAllowlist();
    showToast(`已放行 ${site}，该站点的广告拦截已暂停`);
  } catch (err) {
    setAllowlistHint((err && err.message) || '添加失败，请重试', true);
  } finally {
    state.allowlistBusy = false;
    els.allowlistAddBtn.disabled = false;
  }
}

async function removeAllowlist(site, button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const result = await send({ type: 'REMOVE_ALLOWLIST', site });
    if (!result.ok) throw new Error(result.error || '移除失败');
    state.allowlist = sanitizeAllowlist(result.allowlist);
    renderAllowlist();
    showToast(`已将 ${site} 移出白名单`);
  } catch (err) {
    button.disabled = false;
    showToast((err && err.message) || '移除失败，请重试', 'error');
  }
}

/* ------------------------------------------------------------------ */
/* 自定义网络规则                                                      */
/* ------------------------------------------------------------------ */

function setRulesDiag(tone, text) {
  els.rulesDiag.dataset.tone = tone;
  els.rulesDiagText.textContent = text;
}

function isRulesDirty() {
  return els.rulesInput.value !== state.savedRulesText;
}

function renderRulesErrors(errors) {
  els.rulesErrors.replaceChildren();
  if (!errors.length) {
    els.rulesErrors.hidden = true;
    return;
  }
  els.rulesErrors.hidden = false;
  for (const err of errors.slice(0, 30)) {
    const li = document.createElement('li');
    const snippet = err.text ? `（${err.text}）` : '';
    li.textContent = `第 ${err.line} 行：${err.message}${snippet}`;
    els.rulesErrors.append(li);
  }
  if (errors.length > 30) {
    const li = document.createElement('li');
    li.textContent = `另有 ${errors.length - 30} 处问题未列出，请先修正以上错误。`;
    els.rulesErrors.append(li);
  }
}

function updateRulesState() {
  const text = els.rulesInput.value;
  const dirty = text !== state.savedRulesText;
  const parsed = parseCustomRules(text);
  const locked = state.rulesBusy || !state.loaded;

  els.rulesResetBtn.disabled = locked || !dirty;
  els.rulesSaveBtn.disabled = locked || !dirty || parsed.errors.length > 0;
  renderRulesErrors(parsed.errors);

  if (parsed.errors.length) {
    setRulesDiag('error', `发现 ${parsed.errors.length} 处问题，修正后才能保存`);
    return;
  }

  if (!text.trim()) {
    setRulesDiag('neutral', '尚未填写自定义规则');
    return;
  }

  const blocks = parsed.entries.filter((entry) => entry.action === 'block').length;
  const allows = parsed.entries.length - blocks;
  if (!parsed.entries.length) {
    setRulesDiag('neutral', dirty ? '只有注释，没有可生效的规则' : '没有生效中的自定义规则');
    return;
  }

  const parts = [];
  if (blocks) parts.push(`拦截 ${blocks} 条`);
  if (allows) parts.push(`放行 ${allows} 条`);
  const suffix = dirty ? '尚未保存' : '已生效';
  setRulesDiag('ok', `已识别 ${parsed.entries.length} 条有效规则（${parts.join(' · ')}） · ${suffix}`);
}

async function saveRules() {
  if (state.rulesBusy || !state.loaded) return;
  const text = els.rulesInput.value;
  const parsed = parseCustomRules(text);
  if (parsed.errors.length) {
    updateRulesState();
    showToast('请先修正规则中的错误', 'error');
    return;
  }

  state.rulesBusy = true;
  updateRulesState();
  try {
    const result = await send({ type: 'SAVE_CUSTOM_RULES', text });
    if (!result.ok) {
      if (Array.isArray(result.errors) && result.errors.length) {
        renderRulesErrors(result.errors);
      }
      throw new Error(result.error || '保存失败');
    }
    state.savedRulesText = typeof result.customRulesText === 'string' ? result.customRulesText : text;
    state.customRulesText = state.savedRulesText;
    const total = result.counts ? result.counts.total : parsed.entries.length;
    showToast(total > 0 ? `自定义规则已保存并生效（${total} 条）` : '自定义规则已保存');
  } catch (err) {
    showToast((err && err.message) || '保存失败，请重试', 'error');
  } finally {
    state.rulesBusy = false;
    updateRulesState();
  }
}

function resetRulesEditor() {
  els.rulesInput.value = state.savedRulesText;
  updateRulesState();
}

/* ------------------------------------------------------------------ */
/* 元素拾取规则                                                        */
/* ------------------------------------------------------------------ */

function renderCosmetic() {
  const rules = state.customCosmetic.slice().sort((a, b) => {
    if (a.host !== b.host) return a.host.localeCompare(b.host);
    return (b.createdAt || 0) - (a.createdAt || 0);
  });

  els.cosmeticCount.textContent = `${formatNumber(rules.length)} 条规则`;
  els.cosmeticList.replaceChildren();

  const isEmpty = rules.length === 0;
  els.cosmeticList.hidden = isEmpty;
  els.cosmeticEmpty.hidden = !isEmpty;
  if (isEmpty) return;

  for (const rule of rules) {
    const li = document.createElement('li');
    li.className = 'cosmetic-item';

    const host = document.createElement('span');
    host.className = 'cosmetic-host';
    host.textContent = rule.host;
    host.title = rule.host;

    const selector = document.createElement('code');
    selector.className = 'cosmetic-selector';
    selector.textContent = rule.selector;
    selector.title = rule.selector;

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-btn';
    remove.title = '删除这条隐藏规则';
    remove.setAttribute('aria-label', `删除 ${rule.host} 的隐藏规则`);
    remove.innerHTML = SVG_TRASH;
    remove.addEventListener('click', () => void removeCosmetic(rule.id, remove));

    li.append(host, selector, remove);
    els.cosmeticList.append(li);
  }
}

async function removeCosmetic(id, button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const result = await send({ type: 'REMOVE_COSMETIC_RULE', id });
    if (!result.ok) throw new Error(result.error || '删除失败');
    state.customCosmetic = normalizeCosmetic(result.customCosmetic);
    renderCosmetic();
    showToast('隐藏规则已删除');
  } catch (err) {
    button.disabled = false;
    showToast((err && err.message) || '删除失败，请重试', 'error');
  }
}

/* ------------------------------------------------------------------ */
/* 统计                                                                */
/* ------------------------------------------------------------------ */

function renderStats() {
  const stats = state.stats;
  const todayTotal = stats.network + stats.cosmetic;
  const allTotal = stats.totalNetwork + stats.totalCosmetic;
  els.statTodayNetwork.textContent = formatNumber(stats.network);
  els.statTodayCosmetic.textContent = formatNumber(stats.cosmetic);
  els.statTodayTotal.textContent = formatNumber(todayTotal);
  els.statAllTotal.textContent = formatNumber(allTotal);
}

function disarmResetStats() {
  state.resetArmed = false;
  if (state.resetTimer) {
    clearTimeout(state.resetTimer);
    state.resetTimer = null;
  }
  els.resetStatsBtn.textContent = RESET_STATS_TEXT;
  els.resetStatsBtn.classList.remove('is-confirming');
}

async function handleResetStats() {
  if (!state.resetArmed) {
    state.resetArmed = true;
    els.resetStatsBtn.textContent = RESET_STATS_CONFIRM_TEXT;
    els.resetStatsBtn.classList.add('is-confirming');
    state.resetTimer = setTimeout(disarmResetStats, 3500);
    return;
  }

  disarmResetStats();
  els.resetStatsBtn.disabled = true;
  try {
    const result = await send({ type: 'RESET_STATS' });
    if (!result.ok) throw new Error(result.error || '清空失败');
    state.stats = normalizeStats(result.stats);
    renderStats();
    showToast('统计数据已清空');
  } catch (err) {
    showToast((err && err.message) || '清空失败，请重试', 'error');
  } finally {
    els.resetStatsBtn.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 导航高亮                                                            */
/* ------------------------------------------------------------------ */

function initNavHighlight() {
  const links = Array.from(document.querySelectorAll('.nav-link'));
  if (!links.length) return;

  const update = () => {
    const scrolledToBottom =
      window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    let current = links[0].dataset.nav;
    if (scrolledToBottom) {
      current = links[links.length - 1].dataset.nav;
    } else {
      for (const link of links) {
        const section = document.getElementById(link.dataset.nav);
        if (section && section.getBoundingClientRect().top <= window.innerHeight * 0.32) {
          current = link.dataset.nav;
        }
      }
    }
    for (const link of links) {
      link.classList.toggle('is-active', link.dataset.nav === current);
    }
  };

  let ticking = false;
  window.addEventListener(
    'scroll',
    () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        update();
      });
    },
    { passive: true }
  );
  window.addEventListener('resize', update);
  update();
}

/* ------------------------------------------------------------------ */
/* 渲染与加载                                                          */
/* ------------------------------------------------------------------ */

function renderAll() {
  renderSettings();
  renderRuleCounts();
  renderAllowlist();
  renderCosmetic();
  renderStats();
  updateRulesState();
}

async function loadRuleCounts() {
  await Promise.all(
    RULESET_IDS.map(async (id) => {
      try {
        const response = await fetch(chrome.runtime.getURL(`rules/${id}.json`));
        if (!response.ok) throw new Error(String(response.status));
        const data = await response.json();
        state.ruleCounts[id] = Array.isArray(data) ? data.length : Array.isArray(data.rules) ? data.rules.length : 0;
      } catch {
        state.ruleCounts[id] = null;
      }
    })
  );
  renderRuleCounts();
}

async function loadOverview() {
  const result = await send({ type: 'GET_OVERVIEW' });
  if (!result.ok) throw new Error(result.error || '读取设置失败');
  state.settings = normalizeSettings(result.settings);
  state.allowlist = sanitizeAllowlist(result.allowlist);
  state.customRulesText = typeof result.customRulesText === 'string' ? result.customRulesText : '';
  state.savedRulesText = state.customRulesText;
  state.customCosmetic = normalizeCosmetic(result.customCosmetic);
  state.stats = normalizeStats(result.stats);
  els.rulesInput.value = state.customRulesText;
}

function bindEvents() {
  els.masterToggle.addEventListener('change', () => void handleMasterChange());
  els.blockMediaToggle.addEventListener('change', () => void handleBlockMediaChange());
  for (const input of els.rulesetInputs) {
    input.addEventListener('change', (event) => void handleRulesetChange(event));
  }

  els.allowlistForm.addEventListener('submit', (event) => void addAllowlist(event));
  els.allowlistInput.addEventListener('input', () => {
    if (els.allowlistHint.classList.contains('is-error')) {
      setAllowlistHint(DEFAULT_ALLOWLIST_HINT, false);
    }
  });

  els.rulesInput.addEventListener('input', updateRulesState);
  els.rulesSaveBtn.addEventListener('click', () => void saveRules());
  els.rulesResetBtn.addEventListener('click', resetRulesEditor);

  els.resetStatsBtn.addEventListener('click', () => void handleResetStats());

  window.addEventListener('beforeunload', (event) => {
    if (!state.loaded || !isRulesDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !state.loaded) return;

    if (changes[STORAGE.settings]) {
      state.settings = normalizeSettings(changes[STORAGE.settings].newValue);
      if (!state.settingsBusy) renderSettings();
    }
    if (changes[STORAGE.allowlist]) {
      state.allowlist = sanitizeAllowlist(changes[STORAGE.allowlist].newValue);
      renderAllowlist();
    }
    if (changes[STORAGE.customCosmetic]) {
      state.customCosmetic = normalizeCosmetic(changes[STORAGE.customCosmetic].newValue);
      renderCosmetic();
    }
    if (changes[STORAGE.stats]) {
      state.stats = normalizeStats(changes[STORAGE.stats].newValue);
      renderStats();
    }
    if (changes[STORAGE.customRulesText]) {
      const newValue =
        typeof changes[STORAGE.customRulesText].newValue === 'string'
          ? changes[STORAGE.customRulesText].newValue
          : '';
      const wasPristine = els.rulesInput.value === state.savedRulesText;
      state.savedRulesText = newValue;
      state.customRulesText = newValue;
      if (wasPristine) els.rulesInput.value = newValue;
      updateRulesState();
    }
  });
}

async function init() {
  bindEvents();

  const version = chrome.runtime.getManifest().version;
  els.sideVersion.textContent = `净幕 v${version}`;
  els.footVersion.textContent = `v${version}`;

  els.masterToggle.disabled = true;
  els.blockMediaToggle.disabled = true;
  for (const input of els.rulesetInputs) input.disabled = true;
  els.allowlistAddBtn.disabled = true;
  els.allowlistInput.disabled = true;
  els.rulesInput.disabled = true;

  await Promise.all([
    loadRuleCounts(),
    loadOverview().catch((err) => {
      showToast((err && err.message) || '读取本地设置失败，请刷新页面重试', 'error');
    }),
  ]);

  state.loaded = true;
  els.allowlistInput.disabled = false;
  els.allowlistAddBtn.disabled = false;
  els.rulesInput.disabled = false;
  renderAll();
  initNavHighlight();
}

void init();
