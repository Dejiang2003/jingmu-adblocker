/**
 * 净幕 · 页面内容脚本
 *
 * 职责：
 *   1. 根据设置与站点白名单，注入 / 移除广告位隐藏样式（Constructable Stylesheet）。
 *   2. 统计被隐藏的广告位数量并上报给后台（仅数量，不读取页面内容）。
 *   3. 提供「拾取页面广告」模式：悬停高亮、↑ 选父级、点击隐藏并保存 CSS 选择器。
 *
 * 运行在隔离世界，页面脚本无法访问这里的变量。
 */
(() => {
  'use strict';

  if (globalThis.__JINGMU_CONTENT_LOADED__) return;
  globalThis.__JINGMU_CONTENT_LOADED__ = true;

  const STORAGE = {
    settings: 'settings',
    allowlist: 'allowlist',
    customCosmetic: 'customCosmetic',
  };
  const MAX_SELECTOR_LENGTH = 300;

  function normalizeHost(hostname) {
    let host = String(hostname || '').toLowerCase().replace(/\.+$/, '');
    if (host.startsWith('www.')) host = host.slice(4);
    return host;
  }

  function hostMatches(ruleHost, host) {
    return host === ruleHost || host.endsWith(`.${ruleHost}`);
  }

  const siteKey = normalizeHost(location.hostname);

  const state = {
    active: false,
    settings: null,
    allowlist: [],
    customCosmetic: [],
    sheet: null,
    styleFallback: null,
    activeSelectors: [],
    counted: new WeakSet(),
    observer: null,
    scanTimer: null,
    picker: null,
    toastHost: null,
    toastTimer: null,
    media: {
      enabled: false,
      sheet: null,
      roots: new Map(),
      elements: new Map(),
      hidden: new Map(),
      observer: null,
      sweepTimer: null,
    },
  };

  let loadSequence = 0;

  /* ------------------------------------------------------------------ */
  /* 样式注入与统计                                                      */
  /* ------------------------------------------------------------------ */

  function collectSelectors() {
    const data = globalThis.JINGMU_COSMETIC || { generic: [], sites: {} };
    const selectors = [];

    if (Array.isArray(data.generic)) selectors.push(...data.generic);

    if (data.sites && typeof data.sites === 'object') {
      for (const [keyList, list] of Object.entries(data.sites)) {
        if (!Array.isArray(list)) continue;
        const keys = String(keyList).split('|').map((k) => k.trim().toLowerCase()).filter(Boolean);
        if (keys.some((key) => hostMatches(key, siteKey))) selectors.push(...list);
      }
    }

    for (const rule of state.customCosmetic) {
      if (
        rule &&
        typeof rule.host === 'string' &&
        typeof rule.selector === 'string' &&
        hostMatches(normalizeHost(rule.host), siteKey)
      ) {
        selectors.push(rule.selector);
      }
    }

    // 「屏蔽所有图片与视频」：除网络层拦截请求外，同时隐藏页面中已经加载 / 缓存的
    // 图片与视频元素（包括通过 MSE / blob 播放、网络层无法按类型拦截的视频）。
    if (state.settings && state.settings.blockMedia === true) {
      selectors.push('img, video');
    }

    return [...new Set(selectors)];
  }

  function canUseConstructable() {
    return typeof CSSStyleSheet === 'function' && Array.isArray(document.adoptedStyleSheets);
  }

  function isSafeSelector(selector) {
    return (
      typeof selector === 'string' &&
      selector.length > 0 &&
      selector.length <= 1000 &&
      !/[{};@\u0000-\u001f]/.test(selector) &&
      !selector.includes('</')
    );
  }

  function removeSheet() {
    if (state.sheet) {
      try {
        document.adoptedStyleSheets = [...document.adoptedStyleSheets].filter((s) => s !== state.sheet);
      } catch {
        /* 页面可能替换了 adoptedStyleSheets，忽略 */
      }
      state.sheet = null;
    }
    if (state.styleFallback) {
      try {
        state.styleFallback.remove();
      } catch {
        /* 忽略 */
      }
      state.styleFallback = null;
    }
    state.activeSelectors = [];
  }

  function applyFiltering() {
    const selectors = collectSelectors();
    removeSheet();
    let accepted = [];

    if (canUseConstructable()) {
      try {
        const sheet = new CSSStyleSheet();
        for (const selector of selectors) {
          try {
            sheet.insertRule(`${selector} { display: none !important; }`, sheet.cssRules.length);
            accepted.push(selector);
          } catch {
            /* 跳过无效选择器，不影响其余规则 */
          }
        }
        if (accepted.length) {
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
          state.sheet = sheet;
        }
      } catch {
        accepted = [];
        state.sheet = null;
      }
    }

    // 极少数环境不支持 Constructable Stylesheet 时退回 <style> 元素
    if (!state.sheet) {
      accepted = selectors.filter(isSafeSelector);
      if (accepted.length) {
        const style = document.createElement('style');
        style.setAttribute('data-jingmu', 'cosmetic');
        style.textContent = accepted.map((s) => `${s} { display: none !important; }`).join('\n');
        (document.head || document.documentElement).appendChild(style);
        state.styleFallback = style;
      }
    }

    state.activeSelectors = accepted;
    startObserver();
    scheduleScan(60);
  }

  function startObserver() {
    if (state.observer) return;
    const target = document.documentElement || document;
    state.observer = new MutationObserver(() => scheduleScan(320));
    state.observer.observe(target, { childList: true, subtree: true });
  }

  function stopObserver() {
    if (!state.observer) return;
    try {
      state.observer.disconnect();
    } catch {
      /* 忽略 */
    }
    state.observer = null;
  }

  function teardownFiltering() {
    state.active = false;
    removeSheet();
    stopObserver();
    if (state.scanTimer) {
      clearTimeout(state.scanTimer);
      state.scanTimer = null;
    }
  }

  function scheduleScan(delay = 320) {
    if (!state.active) return;
    if (state.scanTimer) return; // 已有待执行的扫描，合并这次请求
    state.scanTimer = setTimeout(() => {
      state.scanTimer = null;
      scanHiddenElements();
    }, delay);
  }

  function scanHiddenElements() {
    if (!state.active || !state.activeSelectors.length) return;
    const selectors = state.activeSelectors;
    let added = 0;

    let nodes = null;
    try {
      nodes = document.querySelectorAll(selectors.join(','));
    } catch {
      nodes = null;
    }

    if (nodes) {
      for (const el of nodes) {
        if (!state.counted.has(el)) {
          state.counted.add(el);
          added += 1;
        }
      }
    } else {
      for (const selector of selectors) {
        let list;
        try {
          list = document.querySelectorAll(selector);
        } catch {
          continue;
        }
        for (const el of list) {
          if (!state.counted.has(el)) {
            state.counted.add(el);
            added += 1;
          }
        }
      }
    }

    if (added > 0) reportCosmetic(added);
  }

  function reportCosmetic(count) {
    try {
      const result = chrome.runtime.sendMessage({ type: 'COSMETIC_HIDDEN', count });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      /* 扩展被重新加载后旧页面会失效，忽略即可 */
    }
  }

  /* ------------------------------------------------------------------ */
  /* 屏蔽所有图片与视频                                                  */
  /* ------------------------------------------------------------------ */

  const MEDIA_RULE = 'img, video { display: none !important; }';

  /** 用内联样式隐藏 <video>；内联 !important 连站点的内联样式也能覆盖。 */
  function hideVideoElement(el) {
    const media = state.media;
    if (!media.hidden.has(el)) {
      media.hidden.set(el, {
        value: el.style.getPropertyValue('display'),
        priority: el.style.getPropertyPriority('display'),
      });
    }
    if (
      el.style.getPropertyValue('display') !== 'none' ||
      el.style.getPropertyPriority('display') !== 'important'
    ) {
      try {
        el.style.setProperty('display', 'none', 'important');
      } catch {
        /* 忽略 */
      }
    }
  }

  /** 阻止媒体元素播放：暂停已有播放，并拦截之后的 play / playing 事件。 */
  function guardMediaElement(el) {
    const media = state.media;
    if (!media.enabled) return;
    if (!media.elements.has(el)) {
      const onPlay = () => {
        if (!media.enabled) return;
        try {
          el.pause();
        } catch {
          /* 忽略 */
        }
      };
      try {
        el.addEventListener('play', onPlay, true);
        el.addEventListener('playing', onPlay, true);
      } catch {
        /* 忽略 */
      }
      media.elements.set(el, onPlay);
    }
    try {
      if (!el.paused) el.pause();
    } catch {
      /* 忽略 */
    }
  }

  /** 把隐藏 / 暂停样式注入 Shadow DOM（开放的 shadowRoot），覆盖自定义播放器组件。 */
  function processShadowRoot(root) {
    const media = state.media;
    if (!media.enabled || !root) return;
    if (!media.roots.has(root)) {
      const entry = { sheet: null, style: null };
      let adopted = false;

      if (canUseConstructable()) {
        try {
          if (!media.sheet) {
            const sheet = new CSSStyleSheet();
            sheet.insertRule(MEDIA_RULE, 0);
            media.sheet = sheet;
          }
          root.adoptedStyleSheets = [...root.adoptedStyleSheets, media.sheet];
          entry.sheet = media.sheet;
          adopted = true;
        } catch {
          adopted = false;
        }
      }

      if (!adopted) {
        try {
          const style = document.createElement('style');
          style.setAttribute('data-jingmu', 'media');
          style.textContent = MEDIA_RULE;
          root.appendChild(style);
          entry.style = style;
        } catch {
          /* 忽略 */
        }
      }

      media.roots.set(root, entry);
      if (media.observer) {
        try {
          media.observer.observe(root, { childList: true, subtree: true });
        } catch {
          /* 忽略 */
        }
      }
    }
    processMediaNode(root);
  }

  /** 遍历一棵子树（含开放的 Shadow DOM）：隐藏图片 / 视频，暂停音视频。 */
  function processMediaNode(node) {
    const media = state.media;
    if (!media.enabled || !node) return;
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;

    let found = null;
    try {
      found = node.querySelectorAll('img, video, audio');
    } catch {
      found = null;
    }
    if (found) {
      for (const el of found) {
        const tag = el.tagName;
        if (tag === 'VIDEO') {
          hideVideoElement(el);
          guardMediaElement(el);
        } else if (tag === 'AUDIO') {
          guardMediaElement(el);
        }
      }
    }
    if (node.nodeType === 1 && node.tagName === 'VIDEO') {
      hideVideoElement(node);
      guardMediaElement(node);
    } else if (node.nodeType === 1 && node.tagName === 'AUDIO') {
      guardMediaElement(node);
    }

    let all = null;
    try {
      all = node.querySelectorAll('*');
    } catch {
      all = null;
    }
    if (all) {
      for (const el of all) {
        if (el.shadowRoot) processShadowRoot(el.shadowRoot);
      }
    }
  }

  function scheduleMediaSweep() {
    const media = state.media;
    if (!media.enabled || media.sweepTimer) return;
    media.sweepTimer = setTimeout(() => {
      media.sweepTimer = null;
      if (!media.enabled) return;
      processMediaNode(document.documentElement || document);
      scheduleMediaSweep();
    }, 1500);
  }

  function startMediaBlocking() {
    const media = state.media;
    if (media.enabled) return;
    media.enabled = true;

    if (!media.observer) {
      media.observer = new MutationObserver((mutations) => {
        if (!media.enabled) return;
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) processMediaNode(node);
        }
      });
      try {
        media.observer.observe(document.documentElement || document, {
          childList: true,
          subtree: true,
        });
      } catch {
        /* 忽略 */
      }
    }

    processMediaNode(document.documentElement || document);
    scheduleMediaSweep();
  }

  function stopMediaBlocking() {
    const media = state.media;
    if (media.sweepTimer) {
      clearTimeout(media.sweepTimer);
      media.sweepTimer = null;
    }
    if (media.observer) {
      try {
        media.observer.disconnect();
      } catch {
        /* 忽略 */
      }
      media.observer = null;
    }
    for (const [root, entry] of media.roots) {
      try {
        if (entry.sheet) {
          root.adoptedStyleSheets = [...root.adoptedStyleSheets].filter((s) => s !== entry.sheet);
        }
        if (entry.style) entry.style.remove();
      } catch {
        /* 忽略 */
      }
    }
    media.roots.clear();
    media.sheet = null;

    for (const [el, handler] of media.elements) {
      try {
        el.removeEventListener('play', handler, true);
        el.removeEventListener('playing', handler, true);
      } catch {
        /* 忽略 */
      }
    }
    media.elements.clear();

    for (const [el, prev] of media.hidden) {
      try {
        if (
          el.style.getPropertyValue('display') !== 'none' ||
          el.style.getPropertyPriority('display') !== 'important'
        ) {
          continue;
        }
        if (prev.value) {
          el.style.setProperty('display', prev.value, prev.priority || '');
        } else {
          el.style.removeProperty('display');
        }
      } catch {
        /* 忽略 */
      }
    }
    media.hidden.clear();
    media.enabled = false;
  }

  /* ------------------------------------------------------------------ */
  /* 状态加载                                                            */
  /* ------------------------------------------------------------------ */

  function computeActive() {
    // 白名单项匹配自身及其子域名（与 DNR requestDomains 语义一致）
    const allowlisted = state.allowlist.some((item) => hostMatches(item, siteKey));
    return Boolean(state.settings && state.settings.enabled !== false && !allowlisted);
  }

  function refresh() {
    const active = computeActive();
    if (!active) {
      teardownFiltering();
      stopMediaBlocking();
      return;
    }
    state.active = true;
    applyFiltering();
    if (state.settings && state.settings.blockMedia === true) {
      startMediaBlocking();
    } else {
      stopMediaBlocking();
    }
  }

  async function loadState() {
    const seq = ++loadSequence;
    let data;
    try {
      data = await chrome.storage.local.get([
        STORAGE.settings,
        STORAGE.allowlist,
        STORAGE.customCosmetic,
      ]);
    } catch {
      if (seq === loadSequence) {
        state.settings = null;
        teardownFiltering();
        stopMediaBlocking();
      }
      return;
    }
    if (seq !== loadSequence) return;

    const rawSettings = data[STORAGE.settings];
    state.settings = {
      enabled: !rawSettings || rawSettings.enabled !== false,
      blockMedia: Boolean(rawSettings && rawSettings.blockMedia === true),
    };
    state.allowlist = Array.isArray(data[STORAGE.allowlist])
      ? data[STORAGE.allowlist].map(normalizeHost).filter(Boolean)
      : [];
    state.customCosmetic = Array.isArray(data[STORAGE.customCosmetic])
      ? data[STORAGE.customCosmetic]
      : [];

    refresh();
  }

  /* ------------------------------------------------------------------ */
  /* 元素拾取                                                            */
  /* ------------------------------------------------------------------ */

  const STABLE_TOKEN_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/;

  function isStableToken(token) {
    if (!token || !STABLE_TOKEN_RE.test(token)) return false;
    if (/\d{4,}/.test(token)) return false;
    if (/^[a-f0-9]{8,}$/i.test(token)) return false;
    if (token.length >= 12 && /\d/.test(token) && /[a-z]/.test(token) && /[A-Z]/.test(token)) return false;
    return true;
  }

  function isStableClass(cls) {
    if (!cls || cls.length > 32 || !isStableToken(cls)) return false;
    if (/^(?:css|sc|jsx|svelte|emotion|styled|ng|v)-/i.test(cls)) return false;
    return true;
  }

  function stableClasses(el) {
    return Array.from(el.classList || []).filter(isStableClass).slice(0, 3);
  }

  function segmentFor(el) {
    const tag = el.tagName.toLowerCase();
    const classes = stableClasses(el);
    return tag + classes.map((c) => `.${CSS.escape(c)}`).join('');
  }

  function segmentForNth(el) {
    const base = segmentFor(el);
    const parent = el.parentElement;
    if (!parent) return base;
    const siblings = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
    if (siblings.length <= 1) return base;
    return `${base}:nth-of-type(${siblings.indexOf(el) + 1})`;
  }

  function isUniqueFor(selector, el) {
    if (!selector || selector.length > MAX_SELECTOR_LENGTH) return false;
    try {
      const list = document.querySelectorAll(selector);
      return list.length === 1 && list[0] === el;
    } catch {
      return false;
    }
  }

  /** 为元素生成尽量短且唯一的 CSS 选择器；失败返回 null。 */
  function generateSelector(el) {
    if (!(el instanceof Element)) return null;
    if (el === document.documentElement || el === document.body) return null;

    if (isStableToken(el.id)) {
      const idSelector = `#${CSS.escape(el.id)}`;
      if (isUniqueFor(idSelector, el)) return idSelector;
    }

    const parts = [];
    let node = el;

    for (let depth = 0; node && node.nodeType === 1 && depth < 12; depth += 1) {
      // 祖先有稳定且唯一的 id 时，尝试以它为锚点
      if (node !== el && node !== document.body && isStableToken(node.id)) {
        const anchor = `#${CSS.escape(node.id)}`;
        if (isUniqueFor(anchor, node)) {
          const anchored = [anchor, ...parts].join(' > ');
          if (isUniqueFor(anchored, el)) return anchored;
        }
      }

      parts.unshift(segmentFor(node));
      let candidate = parts.join(' > ');
      if (isUniqueFor(candidate, el)) return candidate;

      const nthSegment = segmentForNth(node);
      if (nthSegment !== parts[0]) {
        parts[0] = nthSegment;
        candidate = parts.join(' > ');
        if (isUniqueFor(candidate, el)) return candidate;
      }

      node = node.parentElement;
    }

    // 兜底：从元素一路到 body 的 nth-of-type 路径
    const full = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      full.unshift(segmentForNth(cur));
      if (cur === document.body) break;
      cur = cur.parentElement;
    }
    const fallback = full.join(' > ');
    if (!fallback || fallback.length > MAX_SELECTOR_LENGTH) return null;
    try {
      const list = document.querySelectorAll(fallback);
      if (list.length === 1 && list[0] === el) return fallback;
    } catch {
      /* 忽略 */
    }
    return null;
  }

  function climb(el, levels) {
    let node = el;
    for (let i = 0; i < levels; i += 1) {
      const parent = node.parentElement;
      if (!parent || parent === document.documentElement) break;
      node = parent;
    }
    return node;
  }

  function describeElement(el) {
    let label = el.tagName.toLowerCase();
    if (el.id && isStableToken(el.id)) label += `#${el.id}`;
    const classes = stableClasses(el).slice(0, 2);
    if (classes.length) label += `.${classes.join('.')}`;
    if (label.length > 52) label = `${label.slice(0, 51)}…`;
    return label;
  }

  function endPicker() {
    const picker = state.picker;
    if (!picker) return;
    state.picker = null;

    document.removeEventListener('mousemove', picker.onMove, true);
    document.removeEventListener('mousedown', picker.onDown, true);
    document.removeEventListener('click', picker.onClick, true);
    document.removeEventListener('keydown', picker.onKey, true);
    document.removeEventListener('contextmenu', picker.onContext, true);
    window.removeEventListener('scroll', picker.onScroll, true);
    window.removeEventListener('resize', picker.onScroll, true);

    try {
      picker.host.remove();
    } catch {
      /* 忽略 */
    }
  }

  function startPicker() {
    if (state.picker) endPicker();

    const host = document.createElement('div');
    host.setAttribute('data-jingmu-picker', '');
    host.style.cssText =
      'all: initial !important; position: fixed !important; inset: 0 !important; display: block !important;' +
      ' z-index: 2147483647 !important; pointer-events: none !important; width: auto !important; height: auto !important;';

    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      .box {
        position: fixed; display: none; box-sizing: border-box;
        border: 2px solid #2dd4bf; background: rgba(45, 212, 191, 0.16); border-radius: 4px;
        box-shadow: 0 0 0 1px rgba(4, 28, 25, 0.55), 0 0 0 9999px rgba(4, 22, 19, 0.14);
        pointer-events: none;
      }
      .tip {
        position: fixed; display: none; max-width: 360px; box-sizing: border-box;
        padding: 6px 10px; border-radius: 8px; background: #0c2f2a; color: #f2fbf7;
        font: 500 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3); pointer-events: none;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .tip b { color: #7ce8d2; font-weight: 600; }
      .tip span { color: rgba(236, 250, 245, 0.72); }
    `;

    const box = document.createElement('div');
    box.className = 'box';

    const tip = document.createElement('div');
    tip.className = 'tip';
    const tipLabel = document.createElement('b');
    const tipHint = document.createElement('span');
    tip.append(tipLabel, tipHint);

    shadow.append(style, box, tip);
    (document.documentElement || document).appendChild(host);

    const picker = {
      host,
      box,
      tip,
      tipLabel,
      tipHint,
      base: null,
      current: null,
      offset: 0,
      onMove: null,
      onDown: null,
      onClick: null,
      onKey: null,
      onScroll: null,
      onContext: null,
    };

    const updatePicker = () => {
      const el = picker.base ? climb(picker.base, picker.offset) : null;
      picker.current = el;

      if (!el) {
        box.style.display = 'none';
        tip.style.display = 'none';
        return;
      }

      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.right > 0 &&
        rect.top < vh &&
        rect.left < vw;

      if (!visible) {
        box.style.display = 'none';
        tip.style.display = 'none';
        return;
      }

      const left = Math.max(0, rect.left);
      const top = Math.max(0, rect.top);
      const right = Math.min(vw, Math.max(left, rect.right));
      const bottom = Math.min(vh, Math.max(top, rect.bottom));

      box.style.display = 'block';
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${Math.max(0, right - left)}px`;
      box.style.height = `${Math.max(0, bottom - top)}px`;

      const isPageRoot = el === document.body || el === document.documentElement;
      tipLabel.textContent = isPageRoot ? '不能选择整个页面' : describeElement(el);
      tipHint.textContent = isPageRoot ? '' : ' · ↑ 选父级 · 点击隐藏 · Esc 取消';
      tip.style.display = 'block';

      const tipWidth = tip.offsetWidth;
      const tipHeight = tip.offsetHeight;
      let tipTop = top - tipHeight - 8;
      if (tipTop < 8) tipTop = Math.min(vh - tipHeight - 8, bottom + 8);
      if (tipTop < 8) tipTop = 8;
      const tipLeft = Math.max(8, Math.min(left, vw - tipWidth - 8));
      tip.style.left = `${tipLeft}px`;
      tip.style.top = `${tipTop}px`;
    };

    const onMove = (event) => {
      const target = event.target;
      if (!(target instanceof Element) || target === host) return;
      if (target !== picker.base) {
        picker.base = target;
        picker.offset = 0;
      }
      updatePicker();
    };

    const onDown = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };

    const onContext = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };

    const onScroll = () => {
      if (picker.current) updatePicker();
    };

    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        endPicker();
        return;
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      if (!picker.base) return;

      event.preventDefault();
      event.stopPropagation();

      if (event.key === 'ArrowUp') {
        const next = climb(picker.base, picker.offset + 1);
        if (next !== picker.current) {
          picker.offset += 1;
          updatePicker();
        }
      } else if (picker.offset > 0) {
        picker.offset -= 1;
        updatePicker();
      }
    };

    const onClick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();

      const el = picker.current;
      if (!el) return;
      if (el === document.body || el === document.documentElement) {
        picker.tipLabel.textContent = '请选择具体的广告元素，而不是整个页面';
        picker.tipHint.textContent = '';
        return;
      }

      const selector = generateSelector(el);
      if (!selector) {
        showToast('无法为该元素生成稳定的选择器，请尝试选择它的父级容器', 'error');
        return;
      }

      endPicker();
      state.counted.add(el);
      void savePick(el, selector);
    };

    picker.onMove = onMove;
    picker.onDown = onDown;
    picker.onClick = onClick;
    picker.onKey = onKey;
    picker.onScroll = onScroll;
    picker.onContext = onContext;
    state.picker = picker;

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('contextmenu', onContext, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll, true);
  }

  async function savePick(el, selector) {
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'ADD_COSMETIC_RULE',
        host: siteKey,
        selector,
      });
      if (!result || !result.ok) {
        throw new Error(result && result.error ? result.error : '保存规则失败');
      }
      try {
        if (el.isConnected) el.remove();
      } catch {
        /* 忽略 */
      }
      if (state.active) {
        showToast('已隐藏该元素，规则已保存', 'ok');
      } else {
        showToast('规则已保存，恢复本站拦截后生效', 'ok');
      }
    } catch (err) {
      showToast((err && err.message) || '保存规则失败，请重试', 'error');
    }
  }

  function showToast(text, tone = 'ok') {
    if (state.toastHost) {
      const old = state.toastHost;
      state.toastHost = null;
      try {
        old.remove();
      } catch {
        /* 忽略 */
      }
    }
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }

    const host = document.createElement('div');
    host.style.cssText =
      'all: initial !important; position: fixed !important; left: 50% !important; bottom: 28px !important;' +
      ' transform: translateX(-50%) !important; z-index: 2147483647 !important; pointer-events: none !important; display: block !important;';

    const shadow = host.attachShadow({ mode: 'open' });
    const wrap = document.createElement('div');
    wrap.textContent = text;
    wrap.style.cssText =
      'font: 500 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;' +
      ' padding: 10px 16px; border-radius: 10px; color: #f3fbf8; max-width: 420px; text-align: center;' +
      ` background: ${tone === 'error' ? '#7f1d1d' : '#0e3d36'};` +
      ' box-shadow: 0 10px 30px rgba(0, 0, 0, 0.28); opacity: 0; transform: translateY(6px);' +
      ' transition: opacity 0.18s ease, transform 0.18s ease;';
    shadow.appendChild(wrap);
    (document.body || document.documentElement).appendChild(host);
    state.toastHost = host;

    requestAnimationFrame(() => {
      wrap.style.opacity = '1';
      wrap.style.transform = 'translateY(0)';
    });

    state.toastTimer = setTimeout(() => {
      state.toastTimer = null;
      wrap.style.opacity = '0';
      wrap.style.transform = 'translateY(6px)';
      setTimeout(() => {
        if (host.isConnected) host.remove();
        if (state.toastHost === host) state.toastHost = null;
      }, 220);
    }, 2600);
  }

  /* ------------------------------------------------------------------ */
  /* 消息与事件                                                          */
  /* ------------------------------------------------------------------ */

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;
    if (message.type === 'START_PICKER') {
      startPicker();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes[STORAGE.settings] || changes[STORAGE.allowlist] || changes[STORAGE.customCosmetic]) {
      void loadState();
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => scheduleScan(80), { once: true });
  } else {
    scheduleScan(80);
  }
  window.addEventListener('load', () => scheduleScan(140), { once: true });

  void loadState();
})();
