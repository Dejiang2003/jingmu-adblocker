import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSite, getPageInfo, siteKeyFromHostname, isSiteAllowlisted } from '../lib/site.js';
import { normalizeSettings, normalizeStats, dateKey, formatNumber } from '../lib/settings.js';

test('normalizeSite 处理大小写、www、协议、端口与路径', () => {
  assert.equal(normalizeSite('Example.COM'), 'example.com');
  assert.equal(normalizeSite('  https://www.Example.com/path?q=1#x  '), 'example.com');
  assert.equal(normalizeSite('http://sub.example.com:8080/a/b'), 'sub.example.com');
  assert.equal(normalizeSite('www.example.co.uk'), 'example.co.uk');
  assert.equal(normalizeSite('www.example.com.'), 'example.com');
  assert.equal(normalizeSite('example.com/path'), 'example.com');
  assert.equal(normalizeSite('https://example.com/@alice/posts'), 'example.com');
  assert.equal(normalizeSite('localhost'), 'localhost');
  assert.equal(normalizeSite('http://localhost:3000/page'), 'localhost');
});

test('normalizeSite 将国际化域名转换为 punycode', () => {
  const result = normalizeSite('新闻.中国');
  assert.equal(result, new URL('http://新闻.中国').hostname);
  assert.match(result, /^xn--/);
  assert.equal(normalizeSite('https://www.新闻.中国/a'), result);
});

test('normalizeSite 拒绝无效或非 http(s) 输入', () => {
  const invalid = [
    '',
    '   ',
    null,
    undefined,
    123,
    'foo',
    'not a domain',
    'example..com',
    '-bad.example.com',
    'bad-.example.com',
    'exa_mple.com',
    '127.0.0.1',
    'user@example.com',
    'http://',
    'ftp://example.com/file',
    'javascript:alert(1)',
    'file:///C:/index.html',
    'a'.repeat(300) + '.com',
  ];
  for (const input of invalid) {
    assert.equal(normalizeSite(input), null, `应拒绝：${String(input).slice(0, 40)}`);
  }
});

test('siteKeyFromHostname 只做小写、去尾点与去 www', () => {
  assert.equal(siteKeyFromHostname('WWW.Example.COM.'), 'example.com');
  assert.equal(siteKeyFromHostname('news.example.com'), 'news.example.com');
  assert.equal(siteKeyFromHostname('www.localhost'), 'localhost');
});

test('getPageInfo 识别普通网页与 localhost', () => {
  assert.deepEqual(getPageInfo('https://www.example.com/article?id=1'), {
    supported: true,
    host: 'example.com',
    rawHost: 'www.example.com',
    reason: null,
  });
  assert.deepEqual(getPageInfo('http://sub.example.com/a'), {
    supported: true,
    host: 'sub.example.com',
    rawHost: 'sub.example.com',
    reason: null,
  });
  assert.deepEqual(getPageInfo('http://localhost:5173/'), {
    supported: true,
    host: 'localhost',
    rawHost: 'localhost',
    reason: null,
  });
});

test('getPageInfo 标记浏览器内部页面与扩展商店为不支持', () => {
  for (const url of [
    'chrome://extensions/',
    'edge://settings/privacy',
    'about:blank',
    'chrome-extension://abcdefghijklmnop/popup/popup.html',
    'file:///D:/demo/index.html',
    'view-source:https://example.com/',
  ]) {
    const info = getPageInfo(url);
    assert.equal(info.supported, false, url);
    assert.ok(['protocol', 'invalid'].includes(info.reason), `${url} -> ${info.reason}`);
  }

  for (const url of [
    'https://chromewebstore.google.com/detail/abc',
    'https://chrome.google.com/webstore/detail/abc',
    'https://microsoftedge.microsoft.com/addons/detail/abc',
    'https://addons.mozilla.org/en-US/firefox/addon/abc/',
  ]) {
    const info = getPageInfo(url);
    assert.equal(info.supported, false, url);
    assert.equal(info.reason, 'store', url);
  }
});

test('getPageInfo 对缺失与非法地址返回明确原因', () => {
  assert.equal(getPageInfo(undefined).reason, 'missing');
  assert.equal(getPageInfo('').reason, 'missing');
  assert.equal(getPageInfo('not a url').reason, 'invalid');
  assert.equal(getPageInfo('not a url').supported, false);
});

test('isSiteAllowlisted 同时匹配站点自身与子域名', () => {
  const list = ['example.com', 'news.bbc.co.uk', 'localhost'];
  assert.equal(isSiteAllowlisted(list, 'example.com'), true);
  assert.equal(isSiteAllowlisted(list, 'www.example.com'), true);
  assert.equal(isSiteAllowlisted(list, 'a.b.example.com'), true);
  assert.equal(isSiteAllowlisted(list, 'https://www.example.com/path'), true);
  assert.equal(isSiteAllowlisted(list, 'news.bbc.co.uk'), true);
  assert.equal(isSiteAllowlisted(list, 'sport.news.bbc.co.uk'), true);
  assert.equal(isSiteAllowlisted(list, 'bbc.co.uk'), false, '父域名不应被子域名白名单覆盖');
  assert.equal(isSiteAllowlisted(list, 'notexample.com'), false);
  assert.equal(isSiteAllowlisted(list, 'example.com.evil.test'), false);
  assert.equal(isSiteAllowlisted(list, 'localhost'), true);
  assert.equal(isSiteAllowlisted(list, 'sub.localhost'), true);
  assert.equal(isSiteAllowlisted([], 'example.com'), false);
  assert.equal(isSiteAllowlisted(null, 'example.com'), false);
  assert.equal(isSiteAllowlisted(['not a domain'], 'example.com'), false);
});

test('normalizeSettings 填充默认值并保留关闭项', () => {
  assert.deepEqual(normalizeSettings(undefined), {
    enabled: true,
    rulesets: { ads: true, trackers: true, china: true },
    blockMedia: false,
  });
  assert.deepEqual(normalizeSettings({ enabled: false, rulesets: { ads: false, trackers: 0, china: null } }), {
    enabled: false,
    rulesets: { ads: false, trackers: true, china: true },
    blockMedia: false,
  });
  assert.deepEqual(normalizeSettings('garbage').rulesets, { ads: true, trackers: true, china: true });
});

test('normalizeSettings 仅在 blockMedia 严格为 true 时开启图片视频屏蔽', () => {
  assert.equal(normalizeSettings({ blockMedia: true }).blockMedia, true);
  assert.equal(normalizeSettings({ blockMedia: false }).blockMedia, false);
  assert.equal(normalizeSettings({ blockMedia: 1 }).blockMedia, false);
  assert.equal(normalizeSettings({ blockMedia: 'true' }).blockMedia, false);
});

test('normalizeStats 清洗非法数值并保留累计值', () => {
  assert.deepEqual(normalizeStats(null), {
    date: '',
    network: 0,
    cosmetic: 0,
    totalNetwork: 0,
    totalCosmetic: 0,
  });
  assert.deepEqual(
    normalizeStats({
      date: '2026-12-30',
      network: 3.9,
      cosmetic: -5,
      totalNetwork: '12',
      totalCosmetic: 7,
    }),
    {
      date: '2026-12-30',
      network: 3,
      cosmetic: 0,
      totalNetwork: 0,
      totalCosmetic: 7,
    }
  );
});

test('dateKey 按本地日期格式化为 YYYY-MM-DD', () => {
  assert.equal(dateKey(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  assert.equal(dateKey(new Date(2026, 11, 31, 0, 0)), '2026-12-31');
  assert.match(dateKey(), /^\d{4}-\d{2}-\d{2}$/);
});

test('formatNumber 增加千分位并兼容非法值', () => {
  assert.equal(formatNumber(0), '0');
  assert.equal(formatNumber(NaN), '0');
  assert.equal(formatNumber(undefined), '0');
  assert.match(formatNumber(1234567), /^1\D?234\D?567$/);
});
