import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULESET_IDS, SUBRESOURCE_TYPES, RULE_ID } from '../lib/constants.js';

await import('../content/cosmetic-data.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const exists = (rel) => existsSync(path.join(ROOT, rel));

const manifest = readJson('manifest.json');

const DOMAIN_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

test('manifest.json 是结构完整的 MV3 扩展清单', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(typeof manifest.name, 'string');
  assert.ok(manifest.name.length > 0);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(typeof manifest.description, 'string');
  assert.ok(manifest.minimum_chrome_version);

  for (const permission of ['declarativeNetRequest', 'declarativeNetRequestFeedback', 'storage', 'activeTab', 'contextMenus']) {
    assert.ok(manifest.permissions.includes(permission), `缺少权限 ${permission}`);
  }
  assert.deepEqual(manifest.permissions.slice().sort(), [
    'activeTab',
    'contextMenus',
    'declarativeNetRequest',
    'declarativeNetRequestFeedback',
    'storage',
  ]);
  assert.deepEqual(manifest.host_permissions, ['http://*/*', 'https://*/*']);

  assert.equal(manifest.background.type, 'module');
  assert.ok(exists(manifest.background.service_worker));
  assert.ok(exists(manifest.action.default_popup));
  assert.ok(exists(manifest.options_ui.page));
  assert.equal(manifest.options_ui.open_in_tab, true);

  for (const size of ['16', '32', '48', '128']) {
    assert.ok(exists(manifest.icons[size]), `缺少图标 ${size}`);
    assert.ok(exists(manifest.action.default_icon[size]), `缺少操作图标 ${size}`);
  }
});

test('图标是尺寸正确的 RGBA PNG', () => {
  for (const size of [16, 32, 48, 128]) {
    const buf = readFileSync(path.join(ROOT, 'icons', `icon${size}.png`));
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(buf.readUInt32BE(16), size);
    assert.equal(buf.readUInt32BE(20), size);
    assert.equal(buf[25], 6, '应为 RGBA 颜色类型');
    assert.ok(buf.length > 300);
  }
});

test('内容脚本声明与规则集资源引用都存在且一致', () => {
  assert.equal(manifest.content_scripts.length, 1);
  const cs = manifest.content_scripts[0];
  assert.deepEqual(cs.matches, ['http://*/*', 'https://*/*']);
  assert.equal(cs.run_at, 'document_start');
  assert.equal(cs.all_frames, true);
  for (const file of cs.js) assert.ok(exists(file), `缺少内容脚本 ${file}`);

  const resources = manifest.declarative_net_request.rule_resources;
  assert.deepEqual(resources.map((r) => r.id), RULESET_IDS);
  for (const resource of resources) {
    assert.equal(resource.enabled, true);
    assert.ok(exists(resource.path), `缺少规则文件 ${resource.path}`);
  }
});

test('HTML 页面引用的本地资源都存在，且没有内联远程脚本', () => {
  for (const htmlRel of ['popup/popup.html', 'options/options.html']) {
    const html = read(htmlRel);
    const dir = path.dirname(htmlRel);
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(refs.length > 0);
    for (const ref of refs) {
      if (ref.startsWith('#') || /^[a-z]+:/i.test(ref)) continue;
      const target = path.posix.normalize(path.posix.join(dir, ref));
      assert.ok(exists(target), `${htmlRel} 引用了不存在的文件 ${ref}`);
    }
    assert.ok(!/<script[^>]+src=["']https?:/i.test(html), `${htmlRel} 不应加载远程脚本`);
    assert.ok(!/<link[^>]+href=["']https?:/i.test(html), `${htmlRel} 不应加载远程样式`);
    assert.ok(!/\son[a-z]+\s*=/i.test(html), `${htmlRel} 不应包含内联事件处理器`);
  }
});

test('静态规则集格式有效、ID 唯一、只拦截子资源', () => {
  const allDomains = new Map();
  const allIdsBySet = {};
  let totalRules = 0;

  for (const id of RULESET_IDS) {
    const ruleset = readJson(`rules/${id}.json`);
    assert.ok(Array.isArray(ruleset), `${id} 必须是顶层 JSON 数组（DNR 规则集格式）`);
    assert.ok(ruleset.length >= 20, `${id} 规则数量过少`);
    allIdsBySet[id] = new Set();

    for (const rule of ruleset) {
      totalRules += 1;
      assert.deepEqual(Object.keys(rule).sort(), ['action', 'condition', 'id', 'priority']);
      assert.ok(Number.isInteger(rule.id) && rule.id >= 1);
      assert.ok(!allIdsBySet[id].has(rule.id), `${id} 中规则 ID 重复：${rule.id}`);
      allIdsBySet[id].add(rule.id);

      assert.equal(rule.priority, 1);
      assert.deepEqual(rule.action, { type: 'block' });

      const condition = rule.condition;
      const keys = Object.keys(condition).sort();
      assert.ok(
        JSON.stringify(keys) === JSON.stringify(['requestDomains', 'resourceTypes']) ||
          JSON.stringify(keys) === JSON.stringify(['resourceTypes', 'urlFilter']),
        `${id}#${rule.id} 条件字段不合法：${keys.join(',')}`
      );

      assert.deepEqual(condition.resourceTypes, [...SUBRESOURCE_TYPES]);
      assert.ok(!condition.resourceTypes.includes('main_frame'), '不应拦截主文档导航');

      if (condition.requestDomains) {
        assert.equal(condition.requestDomains.length, 1);
        const domain = condition.requestDomains[0];
        assert.match(domain, DOMAIN_RE, `${id}#${rule.id} 域名不合法：${domain}`);
        assert.equal(domain, domain.toLowerCase());
        assert.ok(!allDomains.has(domain), `域名 ${domain} 在 ${id} 与 ${allDomains.get(domain)} 中重复`);
        allDomains.set(domain, id);
      }

      if (condition.urlFilter) {
        assert.ok(condition.urlFilter.length > 0 && condition.urlFilter.length <= 512);
        assert.match(condition.urlFilter, /^[\x21-\x7e]+$/, 'urlFilter 必须为可见 ASCII');
        assert.ok(condition.urlFilter.includes('.') || condition.urlFilter.includes('|'));
      }
    }
  }

  assert.equal(totalRules, 188, '静态规则总数应与规则生成脚本一致');
  assert.equal(allDomains.size, 180);
});

test('关键广告与追踪域名被覆盖，核心站点不被误伤', () => {
  const covered = new Set();
  for (const id of RULESET_IDS) {
    for (const rule of readJson(`rules/${id}.json`)) {
      if (rule.condition.requestDomains) covered.add(rule.condition.requestDomains[0]);
    }
  }

  const expected = [
    'doubleclick.net',
    'googlesyndication.com',
    'googleadservices.com',
    'googletagservices.com',
    'amazon-adsystem.com',
    'criteo.com',
    'taboola.com',
    'outbrain.com',
    'adsrvr.org',
    'google-analytics.com',
    'scorecardresearch.com',
    'hotjar.com',
    'bat.bing.com',
    'analytics.tiktok.com',
    'pos.baidu.com',
    'cpro.baidustatic.com',
    'hm.baidu.com',
    'gdt.qq.com',
    'tanx.com',
    'alimama.com',
    'cnzz.com',
    'ad.weibo.com',
    // 新增国际广告 / 追踪来源
    'indexww.com',
    'bidswitch.net',
    'rtbhouse.com',
    'mediavine.com',
    'sovrn.com',
    'zemanta.com',
    'hilltopads.net',
    'fwmrm.net',
    'sizmek.com',
    'ads.yahoo.com',
    '2o7.net',
    'flurry.com',
    'exelator.com',
    'id5-sync.com',
    'tr.snapchat.com',
    // 新增国内广告 / 统计来源
    'afd.baidustatic.com',
    'e.qq.com',
    'pingjs.qq.com',
    'tajs.qq.com',
    'alog.umeng.com',
    'adash.m.taobao.com',
    'simba.taobao.com',
    'chanet.com.cn',
    'union.jd.com',
    'ads.sohu.com',
    'erebor.douban.com',
  ];
  for (const domain of expected) assert.ok(covered.has(domain), `应覆盖 ${domain}`);

  // 这些域名自身或作为后缀都不应出现在 requestDomains 中
  const critical = [
    'google.com',
    'facebook.com',
    'github.com',
    'cloudflare.com',
    'alicdn.com',
    'qq.com',
    'baidu.com',
    'bilibili.com',
    'taobao.com',
    'youtube.com',
    'googlevideo.com',
    'wikipedia.org',
    'microsoft.com',
    'apple.com',
  ];
  for (const domain of critical) {
    for (const blocked of covered) {
      assert.ok(
        domain !== blocked && !domain.endsWith(`.${blocked}`),
        `核心域名 ${domain} 会被 requestDomains=${blocked} 误伤`
      );
    }
  }

  const trackerFilters = readJson('rules/trackers.json')
    .map((rule) => rule.condition.urlFilter)
    .filter(Boolean);
  assert.ok(trackerFilters.includes('||facebook.com/tr^'));
  assert.ok(trackerFilters.includes('||connect.facebook.net/*/fbevents.js'));
  assert.ok(trackerFilters.includes('||googletagmanager.com/gtag/js'));
  assert.ok(trackerFilters.includes('||sc-static.net/scevent.min.js'));
});

test('元素隐藏清单结构完整、选择器安全且无重复', () => {
  const data = globalThis.JINGMU_COSMETIC;
  assert.ok(data && typeof data === 'object');
  assert.ok(Array.isArray(data.generic));
  assert.ok(data.generic.length >= 25);
  assert.ok(data.sites && typeof data.sites === 'object');

  const seen = new Set();
  const checkSelector = (selector, context) => {
    assert.equal(typeof selector, 'string', context);
    assert.ok(selector.trim().length > 0, context);
    assert.ok(selector.length <= 300, `${context} 过长：${selector}`);
    assert.ok(!/[{};@\u0000-\u001f]/.test(selector), `${context} 含危险字符：${selector}`);
    assert.ok(!selector.includes('</'), context);
    assert.ok(!seen.has(selector), `选择器重复：${selector}`);
    seen.add(selector);
  };

  for (const selector of data.generic) checkSelector(selector, 'generic');

  let siteSelectorCount = 0;
  for (const [keyList, list] of Object.entries(data.sites)) {
    assert.ok(Array.isArray(list) && list.length > 0, `${keyList} 应为非空数组`);
    for (const key of keyList.split('|')) {
      assert.match(key, DOMAIN_RE, `站点键不合法：${key}`);
    }
    for (const selector of list) {
      checkSelector(selector, keyList);
      siteSelectorCount += 1;
    }
  }
  assert.ok(siteSelectorCount >= 40);

  // 关键站点应包含
  const keys = Object.keys(data.sites);
  for (const expected of ['youtube.com', 'bilibili.com', 'zhihu.com', 'baidu.com', 'google.com', 'weibo.com']) {
    assert.ok(keys.some((key) => key.split('|').includes(expected)), `缺少站点 ${expected}`);
  }
});

test('幂等性：内容脚本与后台的消息类型全部有实现', () => {
  const background = read('background.js');
  const types = [
    'GET_OVERVIEW',
    'GET_TAB_STATS',
    'SET_ENABLED',
    'SET_RULESET',
    'SET_BLOCK_MEDIA',
    'ADD_ALLOWLIST',
    'REMOVE_ALLOWLIST',
    'SAVE_CUSTOM_RULES',
    'ADD_COSMETIC_RULE',
    'REMOVE_COSMETIC_RULE',
    'COSMETIC_HIDDEN',
    'RESET_STATS',
    'START_PICKER',
  ];
  for (const type of types) {
    assert.ok(background.includes(type), `background.js 未处理 ${type}`);
  }
  const content = read('content/content.js');
  assert.ok(content.includes("'START_PICKER'"));
  assert.ok(content.includes("'COSMETIC_HIDDEN'"));
  assert.ok(content.includes("'ADD_COSMETIC_RULE'"));
});

test('动态规则 ID 区间与常量一致且不重叠', () => {
  assert.ok(RULE_ID.allowlistStart >= 1 && RULE_ID.allowlistEnd < RULE_ID.customAllowStart);
  assert.ok(RULE_ID.customAllowEnd < RULE_ID.customBlockStart);
  assert.ok(RULE_ID.customBlockEnd < RULE_ID.mediaBlockStart);
});

test('运行时代码不包含远程地址、动态执行或外部网络 API', () => {
  const runtimeFiles = [
    'manifest.json',
    'background.js',
    'lib/constants.js',
    'lib/settings.js',
    'lib/site.js',
    'lib/custom-rules.js',
    'content/cosmetic-data.js',
    'content/content.js',
    'popup/popup.html',
    'popup/popup.css',
    'popup/popup.js',
    'options/options.html',
    'options/options.css',
    'options/options.js',
  ];

  for (const file of runtimeFiles) {
    assert.ok(statSync(path.join(ROOT, file)).size > 0);
    const text = read(file);
    const urls = (text.match(/https?:\/\/[^\s"'`<>)]+/g) || []).filter(
      (url) => !url.startsWith('http://${') && url !== 'http://*/*' && url !== 'https://*/*'
    );
    assert.deepEqual(urls, [], `${file} 含远程地址：${urls.join(', ')}`);
    assert.ok(!/\beval\s*\(/.test(text), `${file} 不应使用 eval`);
    assert.ok(!/new\s+Function\s*\(/.test(text), `${file} 不应使用 new Function`);
    assert.ok(!/XMLHttpRequest|sendBeacon|new\s+WebSocket/.test(text), `${file} 不应发起外部网络请求`);
  }

  // 唯一的网络读取是 options.js 读取扩展本地打包的规则数量
  const fetches = runtimeFiles.flatMap((file) =>
    [...read(file).matchAll(/fetch\s*\(([^)]*)\)/g)].map((m) => `${file}: ${m[1].trim()}`)
  );
  assert.deepEqual(fetches, ['options/options.js: chrome.runtime.getURL(`rules/${id}.json`']);
});
