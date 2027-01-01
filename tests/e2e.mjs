/**
 * 端到端测试：用本机 Edge / Chrome 无头模式加载未打包扩展，连接本地测试站点，
 * 验证网络拦截、元素隐藏、元素拾取、站点白名单、总开关、弹窗与设置页。
 *
 * 用法：node tests/e2e.mjs
 * 依赖：Node 22+（内置 WebSocket / fetch）与本机 Edge 或 Chrome。
 * 截图输出到 tests/.artifacts/。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { MEDIA_BLOCK_FILE_PATTERN } from '../lib/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = path.join(ROOT, 'tests', '.artifacts');

/* ------------------------------------------------------------------ */
/* 测试站点                                                            */
/* ------------------------------------------------------------------ */

const PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>净幕 E2E</title>
  <style>
    body { margin: 24px; font-family: sans-serif; }
    .ad-banner { width: 180px; height: 70px; background: #fee; }
    #pick-target { width: 200px; height: 90px; margin-top: 12px; padding: 8px; background: #e8f4f0; }
  </style>
</head>
<body>
  <h1 id="content">正常内容应当保持可见</h1>
  <ins class="adsbygoogle" id="ad-generic" style="display:block;width:160px;height:60px">广告位 1</ins>
  <div class="ad-banner" id="ad-banner">广告位 2</div>
  <div id="pick-target" class="promo-slot-xyz">待拾取的元素</div>
  <img id="test-image" src="/pixel.png" alt="测试图片" width="24" height="24">
  <div id="dynamic-host"></div>
  <script src="/ads.js"></script>
  <script>
    window.__loadDynamic = function () {
      const el = document.createElement('div');
      el.className = 'ad-container';
      el.id = 'ad-dynamic';
      el.textContent = '动态广告位';
      document.getElementById('dynamic-host').appendChild(el);
    };
    window.__probeRequests = [];
    // 用 fetch 探测静态规则：fetch 不会阻塞页面的 load 事件，
    // 这样白名单放行外部探测请求时，测试也不会因真实网络延迟而卡住。
    [
      'https://doubleclick.net/e2e.js',
      'https://googlesyndication.com/e2e.js',
      'https://google-analytics.com/e2e.js',
      'https://pos.baidu.com/e2e.js'
    ].forEach(function (u) {
      fetch(u, { mode: 'no-cors', cache: 'no-store' })
        .then(function () { window.__probeRequests.push('ok:' + u); })
        .catch(function () { window.__probeRequests.push('error:' + u); });
    });
  </script>
</body>
</html>`;

let adsRequests = 0;
let imageRequests = 0;
let videoRequests = 0;
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

function startServer() {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/ads.js') {
      adsRequests += 1;
      res.writeHead(200, {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end('window.adsScriptLoaded = (window.adsScriptLoaded || 0) + 1;');
      return;
    }
    if (pathname === '/pixel.png') {
      imageRequests += 1;
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': PIXEL_PNG.length,
        'cache-control': 'no-store',
      });
      res.end(PIXEL_PNG);
      return;
    }
    if (pathname.toLowerCase() === '/clip.mp4') {
      videoRequests += 1;
      res.writeHead(200, {
        'content-type': 'video/mp4',
        'content-length': 4,
        'cache-control': 'no-store',
      });
      res.end('fake');
      return;
    }
    if (pathname === '/page.html' || pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(PAGE_HTML);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });
  return new Promise((resolve) => {
    server.listen(0, () => resolve(server));
  });
}

/* ------------------------------------------------------------------ */
/* 浏览器与 CDP                                                        */
/* ------------------------------------------------------------------ */

function findBrowser() {
  const candidates = [
    process.env.EDGE_PATH,
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

class CDP {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.ws = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
      ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (msg.id) {
          const pending = this.pending.get(msg.id);
          if (!pending) return;
          this.pending.delete(msg.id);
          if (msg.error) {
            pending.reject(new Error(`${pending.method}: ${msg.error.message}`));
          } else {
            pending.resolve(msg.result);
          }
          return;
        }
        const key = `${msg.sessionId || ''}:${msg.method}`;
        const list = this.handlers.get(key);
        if (!list) return;
        for (const fn of [...list]) {
          try {
            fn(msg.params);
          } catch (err) {
            console.error('CDP handler error:', err);
          }
        }
      });
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时：${method}`));
      }, 30000);
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, handler, sessionId) {
    const key = `${sessionId || ''}:${method}`;
    if (!this.handlers.has(key)) this.handlers.set(key, []);
    this.handlers.get(key).push(handler);
  }

  waitFor(method, { timeout = 20000, sessionId, predicate } = {}) {
    return new Promise((resolve, reject) => {
      const key = `${sessionId || ''}:${method}`;
      if (!this.handlers.has(key)) this.handlers.set(key, []);
      const list = this.handlers.get(key);
      const wrapper = (params) => {
        if (predicate && !predicate(params)) return;
        clearTimeout(timer);
        const index = list.indexOf(wrapper);
        if (index >= 0) list.splice(index, 1);
        resolve(params);
      };
      const timer = setTimeout(() => {
        const index = list.indexOf(wrapper);
        if (index >= 0) list.splice(index, 1);
        reject(new Error(`等待 CDP 事件超时：${method}`));
      }, timeout);
      list.push(wrapper);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

async function waitForCondition(fn, label, { timeout = 10000, interval = 100 } = {}) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}${lastError ? `（最后错误：${lastError.message}）` : ''}`);
}

/* ------------------------------------------------------------------ */
/* 运行时环境                                                          */
/* ------------------------------------------------------------------ */

let server = null;
let browser = null;
let cdp = null;
let profileDir = null;
let baseUrl = '';
const exceptions = [];
const consoleErrors = [];
let stepNo = 0;

function step(title) {
  stepNo += 1;
  console.log(`\n[${stepNo}] ${title}`);
}

function makeEval(cdpClient, sessionId, label) {
  return async function evalIn(expression) {
    const res = await cdpClient.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      sessionId
    );
    if (res.exceptionDetails) {
      const details = res.exceptionDetails;
      const text =
        (details.exception && details.exception.description) || details.text || '未知错误';
      throw new Error(`${label} 页面脚本异常：${text}`);
    }
    return res.result ? res.result.value : undefined;
  };
}

async function attachSession(cdpClient, targetId, label) {
  const { sessionId } = await cdpClient.send('Target.attachToTarget', { targetId, flatten: true });
  cdpClient.on(
    'Runtime.exceptionThrown',
    (params) => {
      const d = params.exceptionDetails || {};
      exceptions.push({
        label,
        text: (d.exception && d.exception.description) || d.text || '未知异常',
        url: d.url || '',
      });
    },
    sessionId
  );
  cdpClient.on(
    'Runtime.consoleAPICalled',
    (params) => {
      if (params.type === 'error') {
        const text = (params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ');
        consoleErrors.push({ label, text });
      }
    },
    sessionId
  );
  await cdpClient.send('Runtime.enable', {}, sessionId);
  return sessionId;
}

async function launchBrowser(debugPort, dir) {
  const browserPath = findBrowser();
  if (!browserPath) throw new Error('找不到 Edge / Chrome，请设置 EDGE_PATH 或 CHROME_PATH');

  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-default-apps',
    '--metrics-recording-only',
    '--mute-audio',
    '--hide-scrollbars',
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    `--user-data-dir=${dir}`,
    `--remote-debugging-port=${debugPort}`,
    '--window-size=1280,900',
    'about:blank',
  ];

  const child = spawn(browserPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-16000);
  });

  const wsUrl = await waitForCondition(
    async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
        if (!response.ok) return null;
        const data = await response.json();
        return data.webSocketDebuggerUrl || null;
      } catch {
        return null;
      }
    },
    'Edge 调试端口就绪',
    { timeout: 25000, interval: 250 }
  ).catch((err) => {
    try {
      child.kill();
    } catch {
      /* 忽略 */
    }
    throw new Error(`${err.message}\nEdge stderr:\n${stderr.slice(-1500)}`);
  });

  return { child, wsUrl, getStderr: () => stderr };
}

function killBrowser() {
  if (browser && browser.child && browser.child.pid) {
    try {
      browser.child.kill();
    } catch {
      /* 忽略 */
    }
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/PID', String(browser.child.pid), '/T', '/F'], { windowsHide: true });
      } catch {
        /* 忽略 */
      }
    }
  }
  browser = null;
}

async function captureScreenshot(shared, sessionId, fileName, { fullPage = false } = {}) {
  let restoreViewport = null;
  if (fullPage) {
    const metrics = await shared.send('Page.getLayoutMetrics', {}, sessionId);
    const size = metrics.cssContentSize || metrics.contentSize;
    const current = await shared.send(
      'Runtime.evaluate',
      { expression: '({ w: innerWidth, h: innerHeight })', returnByValue: true },
      sessionId
    );
    const viewport = current.result.value;
    const captureHeight = Math.min(6000, Math.max(viewport.h, Math.ceil(size.height)));
    await shared.send(
      'Emulation.setDeviceMetricsOverride',
      { width: viewport.w, height: captureHeight, deviceScaleFactor: 1, mobile: false },
      sessionId
    );
    await sleep(300);
    restoreViewport = viewport;
  }
  const { data } = await shared.send(
    'Page.captureScreenshot',
    { format: 'png', captureBeyondViewport: false },
    sessionId
  );
  await writeFile(path.join(ARTIFACTS, fileName), Buffer.from(data, 'base64'));
  console.log(`  ↳ 截图 tests/.artifacts/${fileName}`);
  if (restoreViewport) {
    await shared.send(
      'Emulation.setDeviceMetricsOverride',
      { width: restoreViewport.w, height: restoreViewport.h, deviceScaleFactor: 1, mobile: false },
      sessionId
    );
    await sleep(150);
  }
}

async function setColorScheme(shared, sessionId, value) {
  await shared.send(
    'Emulation.setEmulatedMedia',
    { features: [{ name: 'prefers-color-scheme', value }] },
    sessionId
  );
  await sleep(120);
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

async function run() {
  await mkdir(ARTIFACTS, { recursive: true });
  server = await startServer();
  const port = server.address().port;
  baseUrl = `http://localhost:${port}`;
  const pageUrl = `${baseUrl}/page.html`;

  const debugPort = await getFreePort();
  profileDir = await mkdtemp(path.join(os.tmpdir(), 'jingmu-e2e-'));
  browser = await launchBrowser(debugPort, profileDir);
  cdp = new CDP(browser.wsUrl);
  await cdp.connect();

  /* ---------- 找到扩展 Service Worker（Edge 可能自带同名 background.js，需按 manifest 识别） ---------- */
  step('启动浏览器并加载扩展');
  const findOurServiceWorker = async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const candidates = targetInfos.filter(
      (t) =>
        t.type === 'service_worker' &&
        /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url)
    );
    for (const target of candidates) {
      const { sessionId } = await cdp.send('Target.attachToTarget', {
        targetId: target.targetId,
        flatten: true,
      });
      try {
        await cdp.send('Runtime.enable', {}, sessionId);
        const res = await cdp.send(
          'Runtime.evaluate',
          { expression: 'chrome.runtime.getManifest().short_name', returnByValue: true },
          sessionId
        );
        if (res.result && res.result.value === '净幕') {
          await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
          return target;
        }
      } catch {
        /* 不是我们的 Service Worker，继续查找 */
      }
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
    return null;
  };
  const swTarget = await waitForCondition(findOurServiceWorker, '找到扩展 Service Worker', {
    timeout: 20000,
    interval: 300,
  });
  const extensionId = new URL(swTarget.url).host;
  console.log(`  扩展 ID：${extensionId}`);
  const swSession = await attachSession(cdp, swTarget.targetId, 'service-worker');
  const swEval = makeEval(cdp, swSession, 'service-worker');

  // 挂到 Service Worker 的 Log 上，收集它输出的 error 日志
  cdp.on(
    'Log.entryAdded',
    (params) => {
      if (params.entry && params.entry.level === 'error') {
        consoleErrors.push({ label: 'service-worker-log', text: params.entry.text });
      }
    },
    swSession
  );
  await cdp.send('Log.enable', {}, swSession).catch(() => {});

  const getDnrState = () =>
    swEval(`(async () => ({
      enabled: (await chrome.declarativeNetRequest.getEnabledRulesets()).sort(),
      dynamic: (await chrome.declarativeNetRequest.getDynamicRules()).sort((a, b) => a.id - b.id),
      storage: await chrome.storage.local.get(null)
    }))()`);

  /* ---------- 打开设置页（作为扩展页面消息客户端） ---------- */
  const extTargetId = (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId;
  const extSession = await attachSession(cdp, extTargetId, 'options');
  await cdp.send('Page.enable', {}, extSession);
  const extEval = makeEval(cdp, extSession, 'options');
  const extLoaded = cdp.waitFor('Page.loadEventFired', { sessionId: extSession, timeout: 25000 });
  await cdp.send(
    'Page.navigate',
    { url: `chrome-extension://${extensionId}/options/options.html` },
    extSession
  );
  await extLoaded;
  await waitForCondition(
    () =>
      extEval(`Boolean(document.getElementById('master-toggle')) && !document.getElementById('master-toggle').disabled`),
    '设置页初始化'
  );

  const extMessage = (message) =>
    extEval(`chrome.runtime.sendMessage(${JSON.stringify(message)})`);

  let overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overview.ok, true);
  const initialDnr = await getDnrState();
  console.log('  已启用规则集：', initialDnr.enabled.join(', '));
  assert.deepEqual(initialDnr.enabled, ['ads', 'china', 'trackers']);
  assert.deepEqual(initialDnr.dynamic, []);
  assert.deepEqual(overview.settings, { enabled: true, rulesets: { ads: true, trackers: true, china: true }, blockMedia: false });
  assert.deepEqual(overview.allowlist, []);
  assert.equal(overview.customRulesText, '');
  assert.deepEqual(overview.customCosmetic, []);

  /* ---------- 打开本地测试页 ---------- */
  step('打开本地测试页：网络拦截 + 广告位隐藏');
  const pageTargetId = (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId;
  const pageSession = await attachSession(cdp, pageTargetId, 'local-page');
  await cdp.send('Page.enable', {}, pageSession);
  await cdp.send('Network.enable', {}, pageSession).catch(() => {});
  const pageEval = makeEval(cdp, pageSession, 'local-page');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, pageSession);
  const firstLoad = cdp.waitFor('Page.loadEventFired', { sessionId: pageSession, timeout: 25000 });
  await cdp.send('Page.navigate', { url: pageUrl }, pageSession);
  await firstLoad;

  const tabId = await waitForCondition(
    () =>
      swEval(`(async () => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.url && t.url.startsWith(${JSON.stringify(pageUrl)}));
        return tab ? tab.id : null;
      })()`),
    '获取测试页标签 ID'
  );
  console.log('  标签页 ID：', tabId);

  await waitForCondition(
    () => pageEval(`document.readyState === 'complete' && window.adsScriptLoaded === 1`),
    '测试页与 /ads.js 初次加载完成'
  );
  assert.equal(adsRequests, 1, '首次加载时 /ads.js 应正常执行');

  await waitForCondition(
    () =>
      pageEval(`(() => {
        const a = document.getElementById('ad-generic');
        const b = document.getElementById('ad-banner');
        const c = document.getElementById('content');
        return a && b && c && getComputedStyle(a).display === 'none' && getComputedStyle(b).display === 'none' && getComputedStyle(c).display !== 'none';
      })()`),
    '通用广告位被隐藏且正文可见'
  );

  let tabStats = await waitForCondition(async () => {
    const res = await extMessage({ type: 'GET_TAB_STATS', tabId });
    return res.ok && res.tab.network >= 4 && res.tab.cosmetic >= 2 ? res : null;
  }, '初始拦截统计写入');
  console.log('  初始本页统计：', tabStats.tab);
  assert.equal(tabStats.tab.network, 4, '4 个静态探测请求都应被拦截');
  assert.equal(tabStats.tab.cosmetic, 2, '首屏应隐藏 2 个通用广告位');
  const hostNames = tabStats.tab.hosts.map((h) => h.host);
  for (const expected of ['doubleclick.net', 'googlesyndication.com', 'google-analytics.com', 'pos.baidu.com']) {
    assert.ok(hostNames.includes(expected), `拦截来源应包含 ${expected}`);
  }
  assert.equal(tabStats.stats.network, 4);
  assert.equal(tabStats.stats.cosmetic, 2);

  // 动态插入的广告位由 MutationObserver 补扫并隐藏
  await pageEval('window.__loadDynamic(); true');
  await waitForCondition(
    () => pageEval(`getComputedStyle(document.getElementById('ad-dynamic')).display === 'none'`),
    '动态广告位被隐藏'
  );
  tabStats = await waitForCondition(async () => {
    const res = await extMessage({ type: 'GET_TAB_STATS', tabId });
    return res.ok && res.tab.cosmetic >= 3 ? res : null;
  }, '动态广告位计入统计');
  assert.equal(tabStats.tab.cosmetic, 3);
  assert.equal(tabStats.tab.network, 4);

  /* ---------- 自定义网络规则 ---------- */
  step('保存自定义规则 /ads.js 并验证真实拦截');
  const saveRes = await extMessage({ type: 'SAVE_CUSTOM_RULES', text: '! e2e 规则\n/ads.js\n' });
  assert.equal(saveRes.ok, true);
  assert.deepEqual(saveRes.counts, { blocks: 1, allows: 0, total: 1 });

  let dnr = await getDnrState();
  assert.deepEqual(dnr.enabled, ['ads', 'china', 'trackers']);
  assert.equal(dnr.dynamic.length, 1);
  assert.deepEqual(dnr.dynamic[0], {
    id: 10000,
    priority: 1,
    action: { type: 'block' },
    condition: {
      urlFilter: '/ads.js',
      resourceTypes: [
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
      ],
    },
  });

  const adsBeforeReload = adsRequests;
  const reload1 = cdp.waitFor('Page.loadEventFired', { sessionId: pageSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, pageSession);
  await reload1;
  await waitForCondition(
    () => pageEval(`document.readyState === 'complete'`),
    '自定义规则生效后的页面加载'
  );
  await waitForCondition(
    () => pageEval(`window.adsScriptLoaded === undefined`),
    '/ads.js 被自定义规则拦截'
  );
  assert.equal(adsRequests, adsBeforeReload, '被拦截的 /ads.js 不应到达本地服务器');
  await waitForCondition(
    () =>
      pageEval(`getComputedStyle(document.getElementById('ad-generic')).display === 'none' && getComputedStyle(document.getElementById('ad-banner')).display === 'none'`),
    '刷新后通用广告位仍被隐藏'
  );

  tabStats = await waitForCondition(async () => {
    const res = await extMessage({ type: 'GET_TAB_STATS', tabId });
    return res.ok && res.tab.network >= 5 && res.tab.cosmetic >= 2 ? res : null;
  }, '刷新后的拦截统计');
  await sleep(500);
  tabStats = (await extMessage({ type: 'GET_TAB_STATS', tabId })).tab;
  console.log('  刷新后本页统计：', tabStats);
  assert.equal(tabStats.network, 5, '4 个静态 + 1 个自定义拦截');
  assert.equal(tabStats.cosmetic, 2);
  assert.ok(tabStats.hosts.some((h) => h.host === 'localhost'), '自定义规则拦截的来源应显示 localhost');
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overview.stats.network, 9, '今日网络拦截应累计为 4 + 5');
  assert.equal(overview.stats.cosmetic, 5, '今日隐藏应为 3 + 2');

  /* ---------- 元素拾取 ---------- */
  step('元素拾取：悬停、点击、保存规则并在克隆节点上生效');
  await cdp.send('Page.bringToFront', {}, pageSession);
  const startPickerResult = await extEval(
    `chrome.tabs.sendMessage(${tabId}, { type: 'START_PICKER' })`
  );
  assert.deepEqual(startPickerResult, { ok: true });
  await waitForCondition(
    () => pageEval(`Boolean(document.querySelector('[data-jingmu-picker]'))`),
    '拾取蒙层出现'
  );

  const rect = await pageEval(`(() => {
    const el = document.getElementById('pick-target');
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight };
  })()`);
  await sleep(120);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'none', pointerType: 'mouse' }, pageSession);
  await sleep(100);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' }, pageSession);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' }, pageSession);

  await waitForCondition(() => pageEval(`!document.getElementById('pick-target')`), '被拾取的元素被移除');
  await waitForCondition(
    () => pageEval(`!document.querySelector('[data-jingmu-picker]')`),
    '拾取蒙层关闭'
  );
  overview = await waitForCondition(async () => {
    const res = await extMessage({ type: 'GET_OVERVIEW' });
    return res.ok && res.customCosmetic.length === 1 ? res : null;
  }, '拾取规则写入本地存储');
  assert.equal(overview.customCosmetic[0].host, 'localhost');
  assert.equal(overview.customCosmetic[0].selector, '#pick-target');
  console.log('  已保存隐藏规则：', overview.customCosmetic[0]);

  // 新插入的同选择器元素应立即被隐藏（验证样式表会随存储变化重建）
  await pageEval(`(() => {
    const el = document.createElement('div');
    el.id = 'pick-target';
    el.className = 'promo-slot-xyz';
    el.textContent = '克隆的广告位';
    document.body.appendChild(el);
    return true;
  })()`);
  await waitForCondition(
    () => pageEval(`getComputedStyle(document.getElementById('pick-target')).display === 'none'`),
    '自定义隐藏规则对克隆节点生效'
  );
  tabStats = await waitForCondition(async () => {
    const res = await extMessage({ type: 'GET_TAB_STATS', tabId });
    return res.ok && res.tab.cosmetic >= 4 ? res.tab : null;
  }, '拾取与克隆节点计入隐藏统计');
  assert.equal(tabStats.network, 5);
  console.log('  拾取后本页统计：', tabStats);

  // Esc 取消拾取
  await extEval(`chrome.tabs.sendMessage(${tabId}, { type: 'START_PICKER' })`);
  await waitForCondition(() => pageEval(`Boolean(document.querySelector('[data-jingmu-picker]'))`), '再次打开拾取蒙层');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, pageSession);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, pageSession);
  await waitForCondition(() => pageEval(`!document.querySelector('[data-jingmu-picker]')`), 'Esc 取消拾取');
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overview.customCosmetic.length, 1, 'Esc 不应新增规则');
  const todayBeforePopup = { ...overview.stats };
  assert.equal(todayBeforePopup.network, 9);
  assert.equal(todayBeforePopup.cosmetic, 7);

  /* ---------- 弹窗 ---------- */
  step('工具栏弹窗：状态展示、站点白名单、总开关与拾取入口');
  const popupTargetId = (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId;
  const popupSession = await attachSession(cdp, popupTargetId, 'popup');
  await cdp.send('Page.enable', {}, popupSession);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 600, deviceScaleFactor: 2, mobile: false }, popupSession);
  const popupStub = `(() => {
    const fakeTab = { id: ${tabId}, url: ${JSON.stringify(pageUrl)}, active: true, windowId: 1, index: 0 };
    const fakeQuery = () => Promise.resolve([fakeTab]);
    try {
      chrome.tabs.query = fakeQuery;
    } catch (error) {
      try {
        Object.defineProperty(chrome.tabs, 'query', { configurable: true, value: fakeQuery });
      } catch (secondError) {}
    }
  })();`;
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: popupStub }, popupSession);
  const popupLoaded = cdp.waitFor('Page.loadEventFired', { sessionId: popupSession, timeout: 25000 });
  await cdp.send('Page.navigate', { url: `chrome-extension://${extensionId}/popup/popup.html` }, popupSession);
  await popupLoaded;
  const popupEval = makeEval(cdp, popupSession, 'popup');
  await waitForCondition(
    () => popupEval(`document.getElementById('site-host').textContent === 'localhost' && !document.getElementById('master-toggle').disabled`),
    '弹窗初始化并读取到当前站点'
  );

  const expectedTab = await extMessage({ type: 'GET_TAB_STATS', tabId });
  const todayTotal = overview.stats.network + overview.stats.cosmetic;
  const pageTotal = expectedTab.tab.network + expectedTab.tab.cosmetic;
  await sleep(750); // 等数字滚动动画结束
  const popupSnapshot = await popupEval(`(() => ({
    total: document.getElementById('today-total').textContent,
    network: document.getElementById('today-network').textContent,
    cosmetic: document.getElementById('today-cosmetic').textContent,
    pageBadge: document.getElementById('page-badge').textContent,
    host: document.getElementById('site-host').textContent,
    status: document.getElementById('site-status-text').textContent,
    siteChecked: document.getElementById('site-toggle').checked,
    pickDisabled: document.getElementById('pick-btn').disabled,
    sourcesCount: document.querySelectorAll('#sources .source-host').length,
    sourceHosts: Array.from(document.querySelectorAll('#sources .source-host')).map((el) => el.textContent),
    masterChecked: document.getElementById('master-toggle').checked,
    blockMediaChecked: document.getElementById('block-media-toggle').checked,
    pausedHidden: document.getElementById('paused-banner').hidden
  }))()`);
  console.log('  弹窗初始状态：', popupSnapshot);
  assert.equal(popupSnapshot.total, todayTotal.toLocaleString('zh-CN'));
  assert.equal(popupSnapshot.network, overview.stats.network.toLocaleString('zh-CN'));
  assert.equal(popupSnapshot.cosmetic, overview.stats.cosmetic.toLocaleString('zh-CN'));
  assert.equal(popupSnapshot.pageBadge, `本页 ${pageTotal.toLocaleString('zh-CN')}`);
  assert.equal(popupSnapshot.host, 'localhost');
  assert.equal(popupSnapshot.status, '保护中');
  assert.equal(popupSnapshot.siteChecked, true);
  assert.equal(popupSnapshot.pickDisabled, false);
  assert.equal(popupSnapshot.masterChecked, true);
  assert.equal(popupSnapshot.blockMediaChecked, false);
  assert.equal(popupSnapshot.pausedHidden, true);
  assert.ok(popupSnapshot.sourcesCount >= 4);
  assert.ok(popupSnapshot.sourceHosts.includes('doubleclick.net'));
  assert.ok(popupSnapshot.sourceHosts.includes('页面广告位'));

  await popupEval(`window.scrollTo(0, 0); true`);
  await setColorScheme(cdp, popupSession, 'light');
  await captureScreenshot(cdp, popupSession, 'popup-light.png');
  await setColorScheme(cdp, popupSession, 'dark');
  await captureScreenshot(cdp, popupSession, 'popup-dark.png');
  await setColorScheme(cdp, popupSession, 'light');

  // 在本站放行
  await popupEval(`document.getElementById('site-toggle').click(); true`);
  await waitForCondition(
    () => popupEval(`document.getElementById('site-status-text').textContent === '已在本站放行' && document.getElementById('site-toggle').checked === false`),
    '弹窗切换为本站放行'
  );
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.deepEqual(overview.allowlist, ['localhost']);
  dnr = await getDnrState();
  assert.equal(dnr.dynamic.length, 2);
  assert.deepEqual(dnr.dynamic[0], {
    id: 1,
    priority: 1000,
    action: { type: 'allowAllRequests' },
    condition: { requestDomains: ['localhost'], resourceTypes: ['main_frame', 'sub_frame'] },
  });
  assert.equal(dnr.dynamic[1].id, 10000);

  // 内容脚本即时撤掉隐藏样式
  await waitForCondition(
    () =>
      pageEval(`getComputedStyle(document.getElementById('ad-generic')).display !== 'none' && getComputedStyle(document.getElementById('pick-target')).display !== 'none'`),
    '放行后页面隐藏样式即时移除'
  );

  // 放行后刷新：/ads.js 与广告位都应恢复
  const adsBeforeAllowedReload = adsRequests;
  const allowedReload = cdp.waitFor('Page.loadEventFired', { sessionId: pageSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, pageSession);
  await allowedReload;
  await waitForCondition(
    () => pageEval(`document.readyState === 'complete' && window.adsScriptLoaded === 1`),
    '白名单页面刷新后脚本正常执行'
  );
  assert.equal(adsRequests, adsBeforeAllowedReload + 1, '白名单页面的 /ads.js 不应被拦截');
  await waitForCondition(
    () =>
      pageEval(`getComputedStyle(document.getElementById('ad-generic')).display !== 'none' && getComputedStyle(document.getElementById('pick-target')).display !== 'none'`),
    '白名单页面广告位保持可见'
  );
  await sleep(800);
  const allowedTabStats = (await extMessage({ type: 'GET_TAB_STATS', tabId })).tab;
  console.log('  白名单页面本页统计：', allowedTabStats);
  assert.equal(allowedTabStats.network, 0, '白名单页面的所有请求都应放行，不计入网络拦截');
  assert.equal(allowedTabStats.cosmetic, 0, '白名单页面不应有隐藏统计');

  // 重新开启本站拦截
  await popupEval(`document.getElementById('site-toggle').click(); true`);
  await waitForCondition(
    () => popupEval(`document.getElementById('site-status-text').textContent === '保护中' && document.getElementById('site-toggle').checked === true`),
    '弹窗重新开启本站拦截'
  );
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.deepEqual(overview.allowlist, []);
  dnr = await getDnrState();
  assert.equal(dnr.dynamic.length, 1);
  assert.equal(dnr.dynamic[0].id, 10000);

  const adsBeforeBlockedAgain = adsRequests;
  const blockedReload = cdp.waitFor('Page.loadEventFired', { sessionId: pageSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, pageSession);
  await blockedReload;
  await waitForCondition(
    () =>
      pageEval(`document.readyState === 'complete' && window.adsScriptLoaded === undefined && getComputedStyle(document.getElementById('ad-generic')).display === 'none' && getComputedStyle(document.getElementById('pick-target')).display === 'none'`),
    '恢复拦截后刷新：脚本被拦截、广告位与拾取元素被隐藏'
  );
  assert.equal(adsRequests, adsBeforeBlockedAgain, '恢复拦截后 /ads.js 再次被拦截');
  tabStats = await waitForCondition(async () => {
    const res = await extMessage({ type: 'GET_TAB_STATS', tabId });
    return res.ok && res.tab.network >= 5 && res.tab.cosmetic >= 3 ? res : null;
  }, '恢复拦截后的统计');
  await sleep(400);
  tabStats = (await extMessage({ type: 'GET_TAB_STATS', tabId })).tab;
  assert.equal(tabStats.network, 5);
  assert.equal(tabStats.cosmetic, 3, '2 个通用广告位 + 被拾取规则隐藏的 #pick-target');

  // 总开关：关闭
  await popupEval(`document.getElementById('master-toggle').click(); true`);
  await waitForCondition(
    () => popupEval(`!document.getElementById('paused-banner').hidden && document.getElementById('site-status-text').textContent === '等待总开关开启' && document.getElementById('page-badge').textContent === '已暂停'`),
    '弹窗显示总开关已关闭'
  );
  const dnrOff = await getDnrState();
  assert.deepEqual(dnrOff.enabled, []);
  assert.deepEqual(dnrOff.dynamic, []);
  assert.equal(dnrOff.storage.settings.enabled, false);
  assert.equal(dnrOff.storage.customRulesText, '! e2e 规则\n/ads.js\n');
  assert.equal(dnrOff.storage.customCosmetic.length, 1);
  assert.equal(dnrOff.storage.allowlist.length, 0);
  await waitForCondition(
    () => pageEval(`getComputedStyle(document.getElementById('ad-generic')).display !== 'none'`),
    '总开关关闭后页面隐藏样式即时移除'
  );
  let clearedTab = (await extMessage({ type: 'GET_TAB_STATS', tabId })).tab;
  assert.equal(clearedTab.network, 0);
  assert.equal(clearedTab.cosmetic, 0);
  const overviewOff = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overviewOff.stats.network, 14, '今日网络统计应保留（4 + 5 + 5）');
  assert.equal(overviewOff.stats.cosmetic, 10, '今日隐藏统计应保留（3 + 2 + 2 + 3）');

  const adsBeforeMasterOffReload = adsRequests;
  const offReload = cdp.waitFor('Page.loadEventFired', { sessionId: pageSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, pageSession);
  await offReload;
  await waitForCondition(
    () => pageEval(`document.readyState === 'complete' && window.adsScriptLoaded === 1 && getComputedStyle(document.getElementById('ad-generic')).display !== 'none'`),
    '总开关关闭时刷新：无任何拦截'
  );
  assert.equal(adsRequests, adsBeforeMasterOffReload + 1);
  await sleep(500);
  clearedTab = (await extMessage({ type: 'GET_TAB_STATS', tabId })).tab;
  assert.equal(clearedTab.network, 0);
  assert.equal(clearedTab.cosmetic, 0);

  // 总开关：重新开启
  await popupEval(`document.getElementById('master-toggle').click(); true`);
  await waitForCondition(
    () => popupEval(`document.getElementById('paused-banner').hidden && document.getElementById('site-status-text').textContent === '保护中'`),
    '弹窗重新开启总开关'
  );
  dnr = await getDnrState();
  assert.deepEqual(dnr.enabled, ['ads', 'china', 'trackers']);
  assert.equal(dnr.dynamic.length, 1);
  assert.equal(dnr.dynamic[0].id, 10000);
  const adsBeforeFinalReload = adsRequests;
  const onReload = cdp.waitFor('Page.loadEventFired', { sessionId: pageSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, pageSession);
  await onReload;
  await waitForCondition(
    () => pageEval(`document.readyState === 'complete' && window.adsScriptLoaded === undefined && getComputedStyle(document.getElementById('ad-generic')).display === 'none'`),
    '总开关重新开启后恢复防护'
  );
  assert.equal(adsRequests, adsBeforeFinalReload);
  tabStats = await waitForCondition(async () => {
    const res = await extMessage({ type: 'GET_TAB_STATS', tabId });
    return res.ok && res.tab.network >= 5 && res.tab.cosmetic >= 3 ? res : null;
  }, '重新开启后的本页统计');

  // 弹窗的「拾取页面广告」按钮
  await cdp.send('Page.bringToFront', {}, pageSession);
  await popupEval(`document.getElementById('pick-btn').click(); true`);
  await waitForCondition(
    () => pageEval(`Boolean(document.querySelector('[data-jingmu-picker]'))`),
    '弹窗按钮打开页面拾取蒙层'
  );
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, pageSession);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, pageSession);
  await waitForCondition(() => pageEval(`!document.querySelector('[data-jingmu-picker]')`), '弹窗入口的拾取蒙层关闭');
  console.log('  弹窗测试完成');

  /* ---------- 设置页 ---------- */
  step('设置页：展示、规则分类、白名单、自定义规则、统计与截图');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, extSession);
  const optionsLoaded = cdp.waitFor('Page.loadEventFired', { sessionId: extSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, extSession);
  await optionsLoaded;
  await waitForCondition(
    () => extEval(`!document.getElementById('allowlist-input').disabled && document.querySelector('[data-count-for="ads"]').textContent.includes('92')`),
    '设置页重新加载完成'
  );

  const optionsSnapshot = await extEval(`(() => ({
    counts: Object.fromEntries(Array.from(document.querySelectorAll('[data-count-for]')).map((el) => [el.dataset.countFor, el.textContent])),
    masterChecked: document.getElementById('master-toggle').checked,
    masterTag: document.getElementById('master-tag').textContent,
    headPill: document.getElementById('head-pill-text').textContent,
    rulesets: Object.fromEntries(Array.from(document.querySelectorAll('[data-ruleset-toggle]')).map((el) => [el.dataset.rulesetToggle, el.checked])),
    rulesValue: document.getElementById('rules-input').value,
    diagTone: document.getElementById('rules-diag').dataset.tone,
    diagText: document.getElementById('rules-diag-text').textContent,
    saveDisabled: document.getElementById('rules-save-btn').disabled,
    resetDisabled: document.getElementById('rules-reset-btn').disabled,
    errorsHidden: document.getElementById('rules-errors').hidden,
    allowlistCount: document.getElementById('allowlist-count').textContent,
    allowlistEmptyHidden: document.getElementById('allowlist-empty').hidden,
    cosmeticCount: document.getElementById('cosmetic-count').textContent,
    cosmeticHosts: Array.from(document.querySelectorAll('#cosmetic-list .cosmetic-host')).map((el) => el.textContent),
    cosmeticSelectors: Array.from(document.querySelectorAll('#cosmetic-list .cosmetic-selector')).map((el) => el.textContent),
    statNetwork: document.getElementById('stat-today-network').textContent,
    statCosmetic: document.getElementById('stat-today-cosmetic').textContent,
    statTodayTotal: document.getElementById('stat-today-total').textContent,
    statAllTotal: document.getElementById('stat-all-total').textContent
  }))()`);
  console.log('  设置页初始快照：', {
    counts: optionsSnapshot.counts,
    diagText: optionsSnapshot.diagText,
    statAllTotal: optionsSnapshot.statAllTotal,
  });
  assert.deepEqual(optionsSnapshot.counts, {
    ads: '92 条规则',
    trackers: '48 条规则',
    china: '48 条规则',
  });
  assert.equal(optionsSnapshot.masterChecked, true);
  assert.equal(optionsSnapshot.masterTag, '已开启');
  assert.equal(optionsSnapshot.headPill, '防护已开启');
  assert.deepEqual(optionsSnapshot.rulesets, { ads: true, trackers: true, china: true });
  assert.equal(optionsSnapshot.rulesValue, '! e2e 规则\n/ads.js\n');
  assert.equal(optionsSnapshot.diagTone, 'ok');
  assert.ok(optionsSnapshot.diagText.includes('已识别 1 条有效规则'));
  assert.ok(optionsSnapshot.diagText.includes('拦截 1 条'));
  assert.ok(optionsSnapshot.diagText.includes('已生效'));
  assert.equal(optionsSnapshot.saveDisabled, true);
  assert.equal(optionsSnapshot.resetDisabled, true);
  assert.equal(optionsSnapshot.errorsHidden, true);
  assert.equal(optionsSnapshot.allowlistCount, '0 个站点');
  assert.equal(optionsSnapshot.allowlistEmptyHidden, false);
  assert.equal(optionsSnapshot.cosmeticCount, '1 条规则');
  assert.deepEqual(optionsSnapshot.cosmeticHosts, ['localhost']);
  assert.deepEqual(optionsSnapshot.cosmeticSelectors, ['#pick-target']);

  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overview.stats.network, 19);
  assert.equal(overview.stats.cosmetic, 13);
  assert.equal(overview.stats.totalNetwork, 19);
  assert.equal(overview.stats.totalCosmetic, 13);
  assert.equal(optionsSnapshot.statNetwork, '19');
  assert.equal(optionsSnapshot.statCosmetic, '13');
  assert.equal(optionsSnapshot.statTodayTotal, '32');
  assert.equal(optionsSnapshot.statAllTotal, '32');

  // 通过设置页添加白名单
  await extEval(`(() => {
    const input = document.getElementById('allowlist-input');
    input.value = 'https://www.Example.org/path';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('allowlist-form').requestSubmit();
    return true;
  })()`);
  await waitForCondition(
    () => extEval(`document.querySelectorAll('#allowlist-list .site-item').length === 1 && document.querySelector('#allowlist-list .site-item-name').textContent === 'example.org'`),
    '设置页添加 example.org 到白名单'
  );
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.deepEqual(overview.allowlist, ['example.org']);
  dnr = await getDnrState();
  assert.equal(dnr.dynamic.length, 2);
  assert.deepEqual(dnr.dynamic[0].condition.requestDomains, ['example.org']);
  assert.equal(dnr.dynamic[0].action.type, 'allowAllRequests');

  // 等提示条消失后截图
  await waitForCondition(() => extEval(`!document.getElementById('toast').classList.contains('is-visible')`), '设置页提示消失', { timeout: 5000 });
  await sleep(150);
  await setColorScheme(cdp, extSession, 'light');
  await captureScreenshot(cdp, extSession, 'options-light.png', { fullPage: true });
  await setColorScheme(cdp, extSession, 'dark');
  await captureScreenshot(cdp, extSession, 'options-dark.png', { fullPage: true });
  await setColorScheme(cdp, extSession, 'light');

  // 非法与重复输入
  await extEval(`(() => {
    const input = document.getElementById('allowlist-input');
    input.value = 'not a domain';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('allowlist-form').requestSubmit();
    return true;
  })()`);
  let hint = await extEval(`({ text: document.getElementById('allowlist-hint').textContent, error: document.getElementById('allowlist-hint').classList.contains('is-error') })`);
  assert.equal(hint.error, true);
  assert.ok(hint.text.includes('无法识别'));
  assert.equal((await extMessage({ type: 'GET_OVERVIEW' })).allowlist.length, 1);

  await extEval(`(() => {
    const input = document.getElementById('allowlist-input');
    input.value = 'https://www.example.org/another';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('allowlist-form').requestSubmit();
    return true;
  })()`);
  hint = await extEval(`({ text: document.getElementById('allowlist-hint').textContent, error: document.getElementById('allowlist-hint').classList.contains('is-error') })`);
  assert.equal(hint.error, true);
  assert.ok(hint.text.includes('已经在白名单'));
  await extEval(`(() => { const input = document.getElementById('allowlist-input'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);

  // 从设置页移除白名单
  await extEval(`document.querySelector('#allowlist-list .icon-btn').click(); true`);
  await waitForCondition(
    () => extEval(`document.querySelectorAll('#allowlist-list .site-item').length === 0 && !document.getElementById('allowlist-empty').hidden`),
    '设置页移除白名单'
  );
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.deepEqual(overview.allowlist, []);
  dnr = await getDnrState();
  assert.equal(dnr.dynamic.length, 1);

  // 规则分类开关
  await extEval(`document.querySelector('[data-ruleset-toggle="trackers"]').click(); true`);
  await waitForCondition(
    () => extEval(`!document.querySelector('[data-ruleset-toggle="trackers"]').disabled && document.querySelector('[data-ruleset-toggle="trackers"]').checked === false`),
    '设置页关闭隐私追踪分类'
  );
  dnr = await getDnrState();
  assert.deepEqual(dnr.enabled, ['ads', 'china']);
  await extEval(`document.querySelector('[data-ruleset-toggle="trackers"]').click(); true`);
  await waitForCondition(
    () => extEval(`!document.querySelector('[data-ruleset-toggle="trackers"]').disabled && document.querySelector('[data-ruleset-toggle="trackers"]').checked === true`),
    '设置页重新开启隐私追踪分类'
  );
  dnr = await getDnrState();
  assert.deepEqual(dnr.enabled, ['ads', 'china', 'trackers']);

  // 自定义规则：错误校验
  await extEval(`(() => {
    const editor = document.getElementById('rules-input');
    editor.value = 'bad$rule\\n||ads.example.com^\\nexample.org##.ad\\n/ok.js';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const invalidRules = await extEval(`({
    tone: document.getElementById('rules-diag').dataset.tone,
    text: document.getElementById('rules-diag-text').textContent,
    saveDisabled: document.getElementById('rules-save-btn').disabled,
    resetDisabled: document.getElementById('rules-reset-btn').disabled,
    errorsHidden: document.getElementById('rules-errors').hidden,
    errors: Array.from(document.querySelectorAll('#rules-errors li')).map((el) => el.textContent)
  })`);
  assert.equal(invalidRules.tone, 'error');
  assert.ok(invalidRules.text.includes('2 处问题'));
  assert.equal(invalidRules.saveDisabled, true);
  assert.equal(invalidRules.resetDisabled, false);
  assert.equal(invalidRules.errorsHidden, false);
  assert.equal(invalidRules.errors.length, 2);
  assert.ok(invalidRules.errors[0].startsWith('第 1 行：'));
  assert.ok(invalidRules.errors[1].startsWith('第 3 行：'));
  assert.equal((await extMessage({ type: 'GET_OVERVIEW' })).customRulesText, '! e2e 规则\n/ads.js\n');

  // 自定义规则：保存更丰富的一组规则
  const richerRules = '! 自定义规则\n/ads.js\n||custom-ad.example^\n@@||localhost/never-match.js\n';
  await extEval(`(() => {
    const editor = document.getElementById('rules-input');
    editor.value = ${JSON.stringify(richerRules)};
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const validRules = await extEval(`({
    tone: document.getElementById('rules-diag').dataset.tone,
    text: document.getElementById('rules-diag-text').textContent,
    saveDisabled: document.getElementById('rules-save-btn').disabled,
    resetDisabled: document.getElementById('rules-reset-btn').disabled,
    errorsHidden: document.getElementById('rules-errors').hidden
  })`);
  assert.equal(validRules.tone, 'ok');
  assert.ok(validRules.text.includes('已识别 3 条有效规则'));
  assert.ok(validRules.text.includes('拦截 2 条'));
  assert.ok(validRules.text.includes('放行 1 条'));
  assert.ok(validRules.text.includes('尚未保存'));
  assert.equal(validRules.saveDisabled, false);
  assert.equal(validRules.resetDisabled, false);
  assert.equal(validRules.errorsHidden, true);

  await extEval(`document.getElementById('rules-save-btn').click(); true`);
  await waitForCondition(
    () => extEval(`document.getElementById('rules-save-btn').disabled && document.getElementById('rules-reset-btn').disabled && document.getElementById('rules-diag-text').textContent.includes('已生效')`),
    '设置页保存自定义规则'
  );
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overview.customRulesText, richerRules);
  dnr = await getDnrState();
  assert.equal(dnr.dynamic.length, 3);
  const dynByAction = Object.fromEntries(dnr.dynamic.map((rule) => [`${rule.action.type}:${rule.id}`, rule]));
  assert.equal(dynByAction['block:10000'].condition.urlFilter, '/ads.js');
  assert.equal(dynByAction['block:10001'].condition.requestDomains[0], 'custom-ad.example');
  assert.equal(dynByAction['allow:1000'].condition.urlFilter, '||localhost/never-match.js');
  assert.equal(dynByAction['allow:1000'].priority, 100);
  assert.deepEqual(dynByAction['block:10000'].condition.resourceTypes.includes('main_frame'), false);
  assert.deepEqual(dynByAction['allow:1000'].condition.resourceTypes.includes('main_frame'), true);

  // 还原按钮
  await extEval(`(() => {
    const editor = document.getElementById('rules-input');
    editor.value = 'temporary.example.com';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('rules-reset-btn').click();
    return true;
  })()`);
  const afterResetEditor = await extEval(`({
    value: document.getElementById('rules-input').value,
    saveDisabled: document.getElementById('rules-save-btn').disabled,
    resetDisabled: document.getElementById('rules-reset-btn').disabled,
    tone: document.getElementById('rules-diag').dataset.tone,
    text: document.getElementById('rules-diag-text').textContent
  })`);
  assert.equal(afterResetEditor.value, richerRules);
  assert.equal(afterResetEditor.saveDisabled, true);
  assert.equal(afterResetEditor.resetDisabled, true);
  assert.equal(afterResetEditor.tone, 'ok');
  assert.ok(afterResetEditor.text.includes('已生效'));

  // 清空统计（两步确认）
  await extEval(`document.getElementById('reset-stats-btn').click(); true`);
  let resetBtn = await extEval(`({ text: document.getElementById('reset-stats-btn').textContent, confirming: document.getElementById('reset-stats-btn').classList.contains('is-confirming'), total: document.getElementById('stat-today-total').textContent })`);
  assert.equal(resetBtn.confirming, true);
  assert.equal(resetBtn.text, '再次点击确认清空');
  assert.equal(resetBtn.total, '32', '第一次点击只进入确认状态');
  await extEval(`document.getElementById('reset-stats-btn').click(); true`);
  await waitForCondition(
    () => extEval(`document.getElementById('stat-today-total').textContent === '0' && document.getElementById('stat-all-total').textContent === '0' && !document.getElementById('reset-stats-btn').disabled`),
    '设置页清空统计'
  );
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overview.stats.network, 0);
  assert.equal(overview.stats.cosmetic, 0);
  assert.equal(overview.stats.totalNetwork, 0);
  assert.equal(overview.stats.totalCosmetic, 0);
  const cleared = (await extMessage({ type: 'GET_TAB_STATS', tabId })).tab;
  assert.equal(cleared.network, 0);
  assert.equal(cleared.cosmetic, 0);
  dnr = await getDnrState();
  assert.equal(dnr.storage.stats.network, 0);
  assert.equal(dnr.dynamic.length, 3, '清空统计不应影响规则');

  // 窄屏响应式检查
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false }, extSession);
  const mobileLoaded = cdp.waitFor('Page.loadEventFired', { sessionId: extSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, extSession);
  await mobileLoaded;
  await waitForCondition(() => extEval(`!document.getElementById('allowlist-input').disabled`), '窄屏设置页加载完成');
  const overflow = await extEval(`({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })`);
  assert.ok(overflow.scrollWidth <= overflow.innerWidth + 1, `窄屏不应出现横向滚动：${JSON.stringify(overflow)}`);
  await captureScreenshot(cdp, extSession, 'options-mobile.png');
  await cdp.send('Emulation.clearDeviceMetricsOverride', {}, extSession);
  console.log('  设置页测试完成');

  /* ---------- 主域名白名单对子域名的覆盖 ---------- */
  step('主域名白名单对子域名生效：DNR、内容脚本与弹窗保持一致');
  const subPort = new URL(pageUrl).port;
  const subUrl = `http://sub.localhost:${subPort}/page.html`;
  const allowRes = await extMessage({ type: 'ADD_ALLOWLIST', site: 'localhost' });
  assert.equal(allowRes.ok, true);
  assert.deepEqual(allowRes.allowlist, ['localhost']);

  const subTargetId = (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId;
  const subSession = await attachSession(cdp, subTargetId, 'subdomain-page');
  await cdp.send('Page.enable', {}, subSession);
  const subEval = makeEval(cdp, subSession, 'subdomain-page');
  const adsBeforeSub = adsRequests;
  const subLoaded = cdp.waitFor('Page.loadEventFired', { sessionId: subSession, timeout: 25000 });
  await cdp.send('Page.navigate', { url: subUrl }, subSession);
  await subLoaded;
  await waitForCondition(
    () =>
      subEval(`document.readyState === 'complete' && window.adsScriptLoaded === 1 && getComputedStyle(document.getElementById('ad-generic')).display !== 'none' && getComputedStyle(document.getElementById('pick-target')).display !== 'none'`),
    '主域名白名单放行子域名页面'
  );
  assert.equal(adsRequests, adsBeforeSub + 1, '子域名页面应被主域名白名单放行');
  const subTabId = await waitForCondition(
    () =>
      swEval(`(async () => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.url && t.url.startsWith(${JSON.stringify(subUrl)}));
        return tab ? tab.id : null;
      })()`),
    '获取子域名页面标签 ID'
  );
  await sleep(700);
  const subStatsAllowed = (await extMessage({ type: 'GET_TAB_STATS', tabId: subTabId })).tab;
  assert.equal(subStatsAllowed.network, 0);
  assert.equal(subStatsAllowed.cosmetic, 0);

  // 子域名页面的弹窗应显示「已在本站放行」，重新开启时移除覆盖它的主域名白名单项
  const popup2TargetId = (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId;
  const popup2Session = await attachSession(cdp, popup2TargetId, 'popup-subdomain');
  await cdp.send('Page.enable', {}, popup2Session);
  const popup2Stub = `(() => {
    const fakeTab = { id: ${subTabId}, url: ${JSON.stringify(subUrl)}, active: true, windowId: 1, index: 0 };
    const fakeQuery = () => Promise.resolve([fakeTab]);
    try { chrome.tabs.query = fakeQuery; } catch (error) {
      try { Object.defineProperty(chrome.tabs, 'query', { configurable: true, value: fakeQuery }); } catch (secondError) {}
    }
  })();`;
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: popup2Stub }, popup2Session);
  const popup2Loaded = cdp.waitFor('Page.loadEventFired', { sessionId: popup2Session, timeout: 25000 });
  await cdp.send('Page.navigate', { url: `chrome-extension://${extensionId}/popup/popup.html` }, popup2Session);
  await popup2Loaded;
  const popup2Eval = makeEval(cdp, popup2Session, 'popup-subdomain');
  await waitForCondition(
    () =>
      popup2Eval(`document.getElementById('site-host').textContent === 'sub.localhost' && document.getElementById('site-status-text').textContent === '已在本站放行' && document.getElementById('site-toggle').checked === false`),
    '子域名弹窗读取到主域名白名单'
  );
  await popup2Eval(`document.getElementById('site-toggle').click(); true`);
  await waitForCondition(
    () =>
      popup2Eval(`document.getElementById('site-status-text').textContent === '保护中' && document.getElementById('site-toggle').checked === true`),
    '子域名弹窗重新开启拦截并移除主域名白名单'
  );
  assert.deepEqual((await extMessage({ type: 'GET_OVERVIEW' })).allowlist, []);
  dnr = await getDnrState();
  assert.equal(dnr.dynamic.length, 3);
  assert.ok(dnr.dynamic.every((rule) => rule.action.type !== 'allowAllRequests'));

  const adsBeforeSubReload = adsRequests;
  const subReload = cdp.waitFor('Page.loadEventFired', { sessionId: subSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, subSession);
  await subReload;
  await waitForCondition(
    () =>
      subEval(`document.readyState === 'complete' && window.adsScriptLoaded === undefined && getComputedStyle(document.getElementById('ad-generic')).display === 'none' && getComputedStyle(document.getElementById('pick-target')).display === 'none'`),
    '移除白名单后子域名页面恢复拦截与隐藏'
  );
  assert.equal(adsRequests, adsBeforeSubReload, '恢复后子域名的 /ads.js 应再次被拦截');
  const subStatsBlocked = await waitForCondition(async () => {
    const res = await extMessage({ type: 'GET_TAB_STATS', tabId: subTabId });
    return res.ok && res.tab.network >= 5 && res.tab.cosmetic >= 3 ? res.tab : null;
  }, '子域名恢复拦截后的统计');
  assert.equal(subStatsBlocked.network, 5);
  assert.equal(subStatsBlocked.cosmetic, 3);
  console.log('  子域名白名单测试完成');

  /* ---------- 屏蔽所有图片与视频 ---------- */
  step('屏蔽所有图片与视频：开关、DNR 规则与页面效果');
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overview.settings.blockMedia, false);
  const imagesBeforeBlock = imageRequests;
  // 当前页面上的测试图片已正常加载并可见
  const imageBefore = await pageEval(`(() => {
    const img = document.getElementById('test-image');
    return { display: getComputedStyle(img).display, naturalWidth: img.naturalWidth };
  })()`);
  assert.notEqual(imageBefore.display, 'none');
  assert.ok(imageBefore.naturalWidth > 0, '开启前测试图片应已加载');

  await extEval(`document.getElementById('block-media-toggle').click(); true`);
  await waitForCondition(
    () =>
      extEval(`!document.getElementById('block-media-toggle').disabled && document.getElementById('block-media-toggle').checked === true && document.getElementById('block-media-tag').textContent === '已开启'`),
    '设置页开启图片与视频屏蔽'
  );
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overview.settings.blockMedia, true);
  dnr = await getDnrState();
  assert.equal(dnr.dynamic.length, 5);
  assert.deepEqual(
    dnr.dynamic.find((rule) => rule.id === 20000),
    {
      id: 20000,
      priority: 1,
      action: { type: 'block' },
      condition: { resourceTypes: ['image', 'media'] },
    }
  );
  assert.deepEqual(
    dnr.dynamic.find((rule) => rule.id === 20001),
    {
      id: 20001,
      priority: 1,
      action: { type: 'block' },
      condition: {
        regexFilter: MEDIA_BLOCK_FILE_PATTERN,
        isUrlFilterCaseSensitive: false,
        resourceTypes: [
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
        ],
      },
    }
  );
  // 无需刷新：内容脚本立即隐藏页面上已经加载的图片 / 视频元素
  await waitForCondition(
    () => pageEval(`getComputedStyle(document.getElementById('test-image')).display === 'none'`),
    '开启后已加载的图片被立即隐藏'
  );

  // 页面内普通 <video> 与 Shadow DOM 播放器里的图片 / 视频都被隐藏
  await pageEval(`(() => {
    const host = document.createElement('div');
    host.id = 'shadow-host';
    const root = host.attachShadow({ mode: 'open' });
    const img = document.createElement('img');
    img.id = 'shadow-img';
    img.src = '/pixel.png';
    const video = document.createElement('video');
    video.id = 'shadow-video';
    root.append(img, video);
    const lightVideo = document.createElement('video');
    lightVideo.id = 'test-video';
    document.body.append(host, lightVideo);
    return true;
  })()`);
  await waitForCondition(
    () =>
      pageEval(`(() => {
        const host = document.getElementById('shadow-host');
        const root = host && host.shadowRoot;
        if (!root) return false;
        const shadowImg = root.getElementById('shadow-img');
        const shadowVideo = root.getElementById('shadow-video');
        const lightVideo = document.getElementById('test-video');
        return Boolean(shadowImg && shadowVideo && lightVideo) &&
          getComputedStyle(shadowImg).display === 'none' &&
          getComputedStyle(shadowVideo).display === 'none' &&
          getComputedStyle(lightVideo).display === 'none' &&
          lightVideo.style.getPropertyValue('display') === 'none' &&
          lightVideo.style.getPropertyPriority('display') === 'important';
      })()`),
    '普通与 Shadow DOM 中的图片 / 视频元素均被隐藏'
  );

  // 刷新后：网络层拦截所有图片与音视频请求
  const mediaReload = cdp.waitFor('Page.loadEventFired', { sessionId: pageSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, pageSession);
  await mediaReload;
  await waitForCondition(
    () =>
      pageEval(`document.readyState === 'complete' && (() => { const img = document.getElementById('test-image'); return Boolean(img) && getComputedStyle(img).display === 'none'; })()`),
    '刷新后图片元素仍被隐藏'
  );
  await sleep(500);
  assert.equal(imageRequests, imagesBeforeBlock, '开启后图片请求应在网络层被拦截');
  assert.equal(await pageEval(`document.getElementById('test-image').naturalWidth`), 0, '被拦截的图片不应加载成功');

  // 通过 fetch / XHR（MSE 常见方式）拉取的视频文件同样被拦截（扩展名不区分大小写）
  const videoRequestsBefore = videoRequests;
  assert.equal(
    await pageEval(`fetch('/clip.mp4', { cache: 'no-store' }).then(() => 'ok').catch(() => 'blocked')`),
    'blocked',
    '开启后 .mp4 视频请求应被拦截'
  );
  assert.equal(
    await pageEval(`fetch('/CLIP.MP4?token=1', { cache: 'no-store' }).then(() => 'ok').catch(() => 'blocked')`),
    'blocked',
    '扩展名匹配应忽略大小写与查询参数'
  );
  assert.equal(videoRequests, videoRequestsBefore, '被拦截的视频请求不应到达本地服务器');

  // 关闭后恢复：动态规则移除、元素样式还原、刷新后图片与视频重新加载
  await extEval(`document.getElementById('block-media-toggle').click(); true`);
  await waitForCondition(
    () =>
      extEval(`!document.getElementById('block-media-toggle').disabled && document.getElementById('block-media-toggle').checked === false && document.getElementById('block-media-tag').textContent === '已关闭'`),
    '设置页关闭图片与视频屏蔽'
  );
  overview = await extMessage({ type: 'GET_OVERVIEW' });
  assert.equal(overview.settings.blockMedia, false);
  dnr = await getDnrState();
  assert.equal(dnr.dynamic.some((rule) => rule.id === 20000 || rule.id === 20001), false);

  await pageEval(`(() => {
    const host = document.createElement('div');
    host.id = 'shadow-host-off';
    const root = host.attachShadow({ mode: 'open' });
    const video = document.createElement('video');
    video.id = 'shadow-video-off';
    root.append(video);
    document.body.append(host);
    return true;
  })()`);
  await sleep(300);
  const shadowOff = await pageEval(`(() => {
    const root = document.getElementById('shadow-host-off').shadowRoot;
    return { adopted: root.adoptedStyleSheets.length, styles: root.querySelectorAll('style[data-jingmu]').length };
  })()`);
  assert.equal(shadowOff.adopted, 0, '关闭后不应再向新的 Shadow DOM 注入隐藏样式');
  assert.equal(shadowOff.styles, 0);

  const offMediaReload = cdp.waitFor('Page.loadEventFired', { sessionId: pageSession, timeout: 25000 });
  await cdp.send('Page.reload', { ignoreCache: true }, pageSession);
  await offMediaReload;
  await waitForCondition(
    () =>
      pageEval(`(() => {
        const img = document.getElementById('test-image');
        return Boolean(img) && img.complete && img.naturalWidth > 0 && getComputedStyle(img).display !== 'none';
      })()`),
    '关闭后图片恢复正常加载与显示'
  );
  assert.equal(imageRequests, imagesBeforeBlock + 1, '关闭后图片请求应到达本地服务器');
  assert.equal(
    await pageEval(`fetch('/clip.mp4', { cache: 'no-store' }).then((r) => r.status).catch(() => 0)`),
    200,
    '关闭后视频请求应恢复正常'
  );
  assert.equal(videoRequests, videoRequestsBefore + 1, '关闭后视频请求应到达本地服务器');
  console.log('  图片与视频屏蔽测试完成');

  /* ---------- 汇总检查 ---------- */
  step('检查运行期异常');
  const relevantExceptions = exceptions.filter((item) => item.label !== 'local-page');
  const pageExceptions = exceptions.filter((item) => item.label === 'local-page');
  if (pageExceptions.length) console.log('  本地测试页异常：', pageExceptions);
  const relevantConsoleErrors = consoleErrors.filter((item) => item.label !== 'local-page');
  if (relevantConsoleErrors.length) console.log('  控制台 error 日志：', relevantConsoleErrors);
  assert.deepEqual(relevantExceptions, [], '扩展页面不应抛出未捕获异常');
  assert.deepEqual(pageExceptions, [], '测试页不应抛出未捕获异常');
  assert.deepEqual(relevantConsoleErrors, [], '扩展上下文不应输出 error 级日志');
  console.log('\n所有端到端检查通过。');
}

/* ------------------------------------------------------------------ */
/* 清理                                                                */
/* ------------------------------------------------------------------ */

async function cleanup() {
  try {
    if (cdp) cdp.close();
  } catch {
    /* 忽略 */
  }
  killBrowser();
  if (server) {
    try {
      server.closeAllConnections();
    } catch {
      /* 忽略 */
    }
    await new Promise((resolve) => server.close(() => resolve()));
    server = null;
  }
  await sleep(400);
  if (profileDir) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await rm(profileDir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(400);
      }
    }
    profileDir = null;
  }
  // Edge / Chrome 会为未打包扩展在扩展目录生成 _metadata 索引缓存，顺手清理。
  await rm(path.join(ROOT, '_metadata'), { recursive: true, force: true }).catch(() => {});
}

let failure = null;
try {
  await run();
} catch (err) {
  failure = err;
  console.error('\nE2E 失败：', err);
  if (browser && browser.getStderr) {
    console.error('\nEdge stderr 末尾：\n' + browser.getStderr().slice(-1600));
  }
} finally {
  await cleanup();
}

if (failure) process.exit(1);
