import { STORAGE } from '../lib/constants.js';
import { normalizeSettings, formatNumber } from '../lib/settings.js';
import { getPageInfo, normalizeSite, isSiteAllowlisted } from '../lib/site.js';

const $ = (id) => document.getElementById(id);

const els = {
  app: $('app'),
  masterToggle: $('master-toggle'),
  pausedBanner: $('paused-banner'),
  pageBadge: $('page-badge'),
  todayTotal: $('today-total'),
  todayNetwork: $('today-network'),
  todayCosmetic: $('today-cosmetic'),
  siteAvatar: $('site-avatar'),
  siteHost: $('site-host'),
  siteStatus: $('site-status'),
  siteStatusText: $('site-status-text'),
  siteToggle: $('site-toggle'),
  siteSwitchLabel: $('site-switch-label'),
  siteHelp: $('site-help'),
  blockMediaToggle: $('block-media-toggle'),
  mediaDesc: $('media-desc'),
  pickBtn: $('pick-btn'),
  optionsBtn: $('options-btn'),
  sourcesCard: $('sources-card'),
  sources: $('sources'),
  sourcesEmpty: $('sources-empty'),
  version: $('version'),
  toast: $('toast'),
};

const state = {
  loaded: false,
  busy: false,
  tabId: null,
  page: { supported: false, host: null, rawHost: null, reason: 'missing' },
  settings: normalizeSettings(null),
  allowlist: [],
  stats: { network: 0, cosmetic: 0 },
  tab: { network: 0, cosmetic: 0, hosts: [] },
  siteHelpOverride: null,
  toastTimer: null,
};

const displayed = new WeakMap();

function firstChar(host) {
  const ch = String(host || '').replace(/^xn--/i, '').charAt(0);
  return ch ? ch.toUpperCase() : '·';
}

function showToast(text, tone = 'ok') {
  els.toast.textContent = text;
  els.toast.dataset.tone = tone;
  els.toast.classList.add('is-visible');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    state.toastTimer = null;
    els.toast.classList.remove('is-visible');
  }, 2400);
}

function animateCount(el, to, animate) {
  const target = Math.max(0, Math.floor(Number(to) || 0));
  const from = displayed.has(el) ? displayed.get(el) : 0;
  displayed.set(el, target);

  if (el._jingmuRaf) {
    cancelAnimationFrame(el._jingmuRaf);
    el._jingmuRaf = 0;
  }

  const reduced =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (!animate || reduced || from === target) {
    el.textContent = formatNumber(target);
    return;
  }

  const started = performance.now();
  const duration = 520;
  const tick = (now) => {
    const progress = Math.min(1, (now - started) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    el.textContent = formatNumber(Math.round(from + (target - from) * eased));
    if (progress < 1) {
      el._jingmuRaf = requestAnimationFrame(tick);
    } else {
      el._jingmuRaf = 0;
      el.textContent = formatNumber(target);
    }
  };
  el._jingmuRaf = requestAnimationFrame(tick);
}

function syncInteractivity() {
  const locked = state.busy || !state.loaded;
  els.masterToggle.disabled = locked;
  els.blockMediaToggle.disabled = locked;
  els.siteToggle.disabled = locked || !state.page.supported;
  els.pickBtn.disabled = locked || !state.page.supported;
  els.optionsBtn.disabled = state.busy;
}

function renderSite() {
  const page = state.page;

  if (!state.loaded) {
    els.siteHost.textContent = '正在读取当前页面…';
    els.siteAvatar.textContent = '·';
    els.siteStatus.dataset.tone = 'muted';
    els.siteStatusText.textContent = '检查中';
    els.siteHelp.textContent = '正在检查当前页面是否支持拦截。';
    els.siteToggle.checked = false;
    return;
  }

  if (!page.supported) {
    els.siteHost.textContent = page.rawHost || '当前页面';
    els.siteHost.title = page.rawHost || '';
    els.siteAvatar.textContent = page.rawHost ? firstChar(page.rawHost) : '—';
    els.siteStatus.dataset.tone = 'muted';
    els.siteStatusText.textContent =
      page.reason === 'store' ? '扩展商店页面不受支持' : '当前页面不支持拦截';
    els.siteToggle.checked = false;
    els.siteSwitchLabel.title = '当前页面不支持拦截';
    els.siteHelp.textContent =
      page.reason === 'store'
        ? '浏览器会禁止扩展在此类页面运行，切换到普通网页后即可正常拦截。'
        : '浏览器内置页面、本地文件等页面无法注入拦截规则，请切换到 http / https 网页。';
    return;
  }

  const allowlisted = isSiteAllowlisted(state.allowlist, page.host);
  els.siteHost.textContent = page.host;
  els.siteHost.title = page.rawHost || page.host;
  els.siteAvatar.textContent = firstChar(page.host);
  els.siteToggle.checked = !allowlisted;
  els.siteSwitchLabel.title = '在此网站拦截';

  if (allowlisted) {
    els.siteStatus.dataset.tone = 'warn';
    els.siteStatusText.textContent = '已在本站放行';
    els.siteHelp.textContent = state.siteHelpOverride || '已在本站放行，不再拦截本站的广告与追踪请求。';
  } else if (!state.settings.enabled) {
    els.siteStatus.dataset.tone = 'warn';
    els.siteStatusText.textContent = '等待总开关开启';
    els.siteHelp.textContent = '总开关关闭期间不会拦截；开启总开关后本站立即恢复防护。';
  } else {
    els.siteStatus.dataset.tone = 'ok';
    els.siteStatusText.textContent = '保护中';
    els.siteHelp.textContent =
      state.siteHelpOverride || '自动拦截本站的广告与追踪请求，并隐藏常见广告位。';
  }
}

function renderSources() {
  if (!state.loaded) {
    els.sourcesCard.hidden = true;
    els.sourcesEmpty.hidden = false;
    els.sourcesEmpty.textContent = '正在读取本页拦截记录…';
    return;
  }

  const entries = (Array.isArray(state.tab.hosts) ? state.tab.hosts : []).map((item) => ({
    host: item.host,
    count: item.count,
    cosmetic: false,
  }));
  if (state.tab.cosmetic > 0) {
    entries.push({ host: '页面广告位', count: state.tab.cosmetic, cosmetic: true });
  }
  entries.sort((a, b) => b.count - a.count || Number(a.cosmetic) - Number(b.cosmetic));
  const top = entries.slice(0, 5);

  els.sources.replaceChildren();

  if (!top.length) {
    els.sourcesCard.hidden = true;
    els.sourcesEmpty.hidden = false;
    if (!state.page.supported) {
      els.sourcesEmpty.textContent = '切换到普通网页后，这里会显示本页拦截来源。';
    } else if (!state.settings.enabled) {
      els.sourcesEmpty.textContent = '拦截已暂停，开启总开关后将重新统计本页拦截。';
    } else {
      els.sourcesEmpty.textContent = '本页还没有拦截记录，继续浏览，净幕会自动清理广告。';
    }
    return;
  }

  els.sourcesCard.hidden = false;
  els.sourcesEmpty.hidden = true;

  for (const entry of top) {
    const li = document.createElement('li');
    const dot = document.createElement('span');
    dot.className = entry.cosmetic ? 'source-dot source-dot--cosmetic' : 'source-dot';
    const host = document.createElement('span');
    host.className = 'source-host';
    host.textContent = entry.host;
    host.title = entry.host;
    const count = document.createElement('span');
    count.className = 'source-count';
    count.textContent = `×${formatNumber(entry.count)}`;
    li.append(dot, host, count);
    els.sources.append(li);
  }
}

function render(animate = false) {
  const enabled = state.settings.enabled !== false;
  els.app.classList.toggle('is-paused', state.loaded && !enabled);
  els.pausedBanner.hidden = !state.loaded || enabled;
  els.masterToggle.checked = enabled;
  els.blockMediaToggle.checked = state.settings.blockMedia === true;
  els.mediaDesc.textContent = !enabled
    ? '总开关关闭时不会生效，开启总开关后屏蔽所有图片与视频。'
    : state.settings.blockMedia === true
      ? '已屏蔽全部图片与视频，白名单站点除外。'
      : '开启后拦截所有图片与视频请求，并隐藏页面中的图片和视频。';

  const todayNetwork = state.stats.network || 0;
  const todayCosmetic = state.stats.cosmetic || 0;
  const pageTotal = (state.tab.network || 0) + (state.tab.cosmetic || 0);

  animateCount(els.todayNetwork, todayNetwork, animate);
  animateCount(els.todayCosmetic, todayCosmetic, animate);
  animateCount(els.todayTotal, todayNetwork + todayCosmetic, animate);

  if (!state.loaded) {
    els.pageBadge.textContent = '读取中';
  } else if (!enabled) {
    els.pageBadge.textContent = '已暂停';
  } else {
    els.pageBadge.textContent = `本页 ${formatNumber(pageTotal)}`;
  }

  renderSite();
  renderSources();
  syncInteractivity();
}

async function fetchTabData() {
  if (!Number.isInteger(state.tabId) || state.tabId < 0) return null;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'GET_TAB_STATS', tabId: state.tabId });
    return result && result.ok ? result : null;
  } catch {
    return null;
  }
}

function applyTabData(data) {
  if (!data) return;
  state.tab = {
    network: Math.max(0, Number(data.tab && data.tab.network) || 0),
    cosmetic: Math.max(0, Number(data.tab && data.tab.cosmetic) || 0),
    hosts: Array.isArray(data.tab && data.tab.hosts) ? data.tab.hosts : [],
  };
  state.stats = {
    network: Math.max(0, Number(data.stats && data.stats.network) || 0),
    cosmetic: Math.max(0, Number(data.stats && data.stats.cosmetic) || 0),
  };
}

function setBusy(busy) {
  state.busy = busy;
  syncInteractivity();
}

async function handleMasterChange() {
  if (state.busy || !state.loaded) return;
  const desired = els.masterToggle.checked;
  setBusy(true);
  try {
    const result = await chrome.runtime.sendMessage({ type: 'SET_ENABLED', enabled: desired });
    if (!result || !result.ok) throw new Error((result && result.error) || '操作失败');
    state.settings = normalizeSettings(result.settings);
    state.siteHelpOverride = null;
    applyTabData(await fetchTabData());
    showToast(desired ? '广告拦截已开启' : '广告拦截已暂停', 'ok');
  } catch (err) {
    showToast((err && err.message) || '操作失败，请重试', 'error');
  } finally {
    state.busy = false;
    render(false);
  }
}

async function handleBlockMediaChange() {
  if (state.busy || !state.loaded) return;
  const desired = els.blockMediaToggle.checked;
  setBusy(true);
  try {
    const result = await chrome.runtime.sendMessage({ type: 'SET_BLOCK_MEDIA', enabled: desired });
    if (!result || !result.ok) throw new Error((result && result.error) || '操作失败');
    state.settings = normalizeSettings(result.settings);
    showToast(desired ? '已开启图片与视频屏蔽，刷新页面后效果更完整' : '已关闭图片与视频屏蔽', 'ok');
  } catch (err) {
    showToast((err && err.message) || '操作失败，请重试', 'error');
  } finally {
    state.busy = false;
    render(false);
  }
}

async function handleSiteChange() {
  if (state.busy || !state.loaded || !state.page.supported || !state.page.host) return;
  const blockHere = els.siteToggle.checked;
  // 当前站点可能是被主域名白名单（如 example.com）一并放行的；
  // 重新开启拦截时移除覆盖它的那一条白名单项。
  const covering = state.allowlist.find(
    (item) => state.page.host === item || state.page.host.endsWith(`.${item}`)
  );
  const removeTarget = covering || state.page.host;
  setBusy(true);
  try {
    const result = blockHere
      ? await chrome.runtime.sendMessage({ type: 'REMOVE_ALLOWLIST', site: removeTarget })
      : await chrome.runtime.sendMessage({ type: 'ADD_ALLOWLIST', site: state.page.host });
    if (!result || !result.ok) throw new Error((result && result.error) || '操作失败');
    state.allowlist = Array.isArray(result.allowlist)
      ? result.allowlist.map(normalizeSite).filter(Boolean)
      : state.allowlist;
    state.siteHelpOverride = blockHere
      ? '已恢复本站拦截，刷新页面后效果更完整。'
      : '已在本站放行，不再拦截本站的广告与追踪请求。';
    showToast(blockHere ? '已恢复本站拦截' : '已在本站放行', 'ok');
  } catch (err) {
    showToast((err && err.message) || '操作失败，请重试', 'error');
  } finally {
    state.busy = false;
    render(false);
  }
}

async function handlePick() {
  if (state.busy || !state.loaded || !state.page.supported || !Number.isInteger(state.tabId)) return;
  try {
    await chrome.tabs.sendMessage(state.tabId, { type: 'START_PICKER' });
    window.close();
  } catch {
    showToast('请先刷新当前页面，再使用元素拾取', 'error');
  }
}

function handleOptions() {
  if (state.busy) return;
  try {
    const opening = chrome.runtime.openOptionsPage();
    if (opening && typeof opening.catch === 'function') opening.catch(() => {});
  } catch {
    /* 忽略 */
  }
  window.close();
}

function bindEvents() {
  els.masterToggle.addEventListener('change', () => void handleMasterChange());
  els.blockMediaToggle.addEventListener('change', () => void handleBlockMediaChange());
  els.siteToggle.addEventListener('change', () => void handleSiteChange());
  els.pickBtn.addEventListener('click', () => void handlePick());
  els.optionsBtn.addEventListener('click', handleOptions);
}

async function init() {
  bindEvents();
  els.version.textContent = `v${chrome.runtime.getManifest().version}`;
  render(false);

  let tab = null;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }

  state.tabId = tab && Number.isInteger(tab.id) ? tab.id : null;
  state.page = getPageInfo(tab && tab.url ? tab.url : '');

  try {
    const [stored, tabData] = await Promise.all([
      chrome.storage.local.get([STORAGE.settings, STORAGE.allowlist]),
      fetchTabData(),
    ]);
    state.settings = normalizeSettings(stored[STORAGE.settings]);
    state.allowlist = Array.isArray(stored[STORAGE.allowlist])
      ? stored[STORAGE.allowlist].map(normalizeSite).filter(Boolean)
      : [];
    applyTabData(tabData);
  } catch {
    showToast('读取本地设置失败，请重试', 'error');
  }

  state.loaded = true;
  render(true);
}

void init();
