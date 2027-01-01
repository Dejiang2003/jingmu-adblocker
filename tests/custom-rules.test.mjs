import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCustomRules,
  buildCustomDnrRules,
  buildAllowlistRules,
  buildMediaBlockRules,
} from '../lib/custom-rules.js';
import {
  RULE_ID,
  SUBRESOURCE_TYPES,
  ALL_RESOURCE_TYPES,
  MEDIA_BLOCK_RESOURCE_TYPES,
  MEDIA_BLOCK_FILE_PATTERN,
  MAX_CUSTOM_RULES,
  MAX_ALLOWLIST_SITES,
} from '../lib/constants.js';

test('注释、空行、Adblock 文件头与重复规则会被忽略', () => {
  const parsed = parseCustomRules(
    ['! comment', '# comment', '  ', '[Adblock Plus 2.0]', '||ads.example.com^', 'ads.example.com', 'example.org', ''].join('\n')
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(parsed.entries[0], {
    action: 'block',
    kind: 'domain',
    value: 'ads.example.com',
    source: '||ads.example.com^',
  });
  assert.equal(parsed.entries[1].value, 'example.org');
  assert.equal(parsed.entries[1].kind, 'domain');
});

test('三种域名写法都会被规范化为 requestDomains + 小写', () => {
  const parsed = parseCustomRules('Example.COM\n*.sub.example.net\n||third.example.org^\nwww.fourth.example.com');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.entries.map((entry) => entry.value),
    ['example.com', 'sub.example.net', 'third.example.org', 'www.fourth.example.com']
  );
  assert.ok(parsed.entries.every((entry) => entry.kind === 'domain' && entry.action === 'block'));
});

test('国际化域名会被转换为 punycode', () => {
  const parsed = parseCustomRules('例子.测试');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].kind, 'domain');
  assert.match(parsed.entries[0].value, /^xn--/);
  assert.equal(parsed.entries[0].value, new URL('http://例子.测试').hostname);
});

test('URL 片段规则与通配符规则按 urlFilter 解析', () => {
  const parsed = parseCustomRules(
    ['/ads.js', '/ads/banner.js', '||example.com/ad/*', 'cdn.example.com/tracker.js', 'example.com/sp.js?v=1'].join('\n')
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 5);
  assert.ok(parsed.entries.every((entry) => entry.kind === 'pattern' && entry.action === 'block'));
  assert.deepEqual(
    parsed.entries.map((entry) => entry.value),
    ['/ads.js', '/ads/banner.js', '||example.com/ad/*', 'cdn.example.com/tracker.js', 'example.com/sp.js?v=1']
  );
});

test('IP 地址与 localhost 使用 ||host^ 形式的 urlFilter', () => {
  const parsed = parseCustomRules('127.0.0.1\nlocalhost\n@@localhost');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 3);
  assert.deepEqual(parsed.entries[0], {
    action: 'block',
    kind: 'pattern',
    value: '||127.0.0.1^',
    source: '127.0.0.1',
  });
  assert.equal(parsed.entries[1].value, '||localhost^');
  assert.equal(parsed.entries[1].action, 'block');
  assert.equal(parsed.entries[2].action, 'allow');
  assert.equal(parsed.entries[2].value, '||localhost^');
});

test('放行规则支持域名与 URL 两种形式', () => {
  const parsed = parseCustomRules('@@example.com\n@@||cdn.example.com/ok.js');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0].action, 'allow');
  assert.equal(parsed.entries[0].kind, 'domain');
  assert.equal(parsed.entries[1].action, 'allow');
  assert.equal(parsed.entries[1].kind, 'pattern');
  assert.equal(parsed.entries[1].value, '||cdn.example.com/ok.js');
});

test('同一内容既拦截又放行时两条规则都会保留', () => {
  const parsed = parseCustomRules('example.com\n@@example.com');
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(parsed.entries.map((entry) => entry.action), ['block', 'allow']);
});

test('不支持的语法会给出明确错误', () => {
  const cases = [
    ['||example.com^$third-party', /\$ 修饰符/],
    ['example.com##.ad', /元素隐藏语法/],
    ['example.com#@#.ad', /元素隐藏语法/],
    ['ads', /过于宽泛/],
    ['*', /过于宽泛/],
    ['foo bar', /空格/],
    ['例子.中国/广告', /ASCII/],
    ['@@', /为空/],
  ];
  for (const [line, pattern] of cases) {
    const parsed = parseCustomRules(line);
    assert.equal(parsed.entries.length, 0, `应拒绝：${line}`);
    assert.equal(parsed.errors.length, 1, `应报告一条错误：${line}`);
    assert.match(parsed.errors[0].message, pattern);
    assert.equal(parsed.errors[0].line, 1);
  }
});

test('错误行号准确，合法规则不会因其他行出错而丢失', () => {
  const parsed = parseCustomRules(['! ok', 'example.com', 'bad$rule', '', '||ok.example.org^'].join('\n'));
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.errors.length, 1);
  assert.equal(parsed.errors[0].line, 3);
});

test('超过单类上限的规则会被拒绝并报错', () => {
  const lines = [];
  for (let i = 0; i <= MAX_CUSTOM_RULES; i += 1) lines.push(`ad${i}.example.com`);
  const parsed = parseCustomRules(lines.join('\n'));
  assert.equal(parsed.entries.length, MAX_CUSTOM_RULES);
  assert.equal(parsed.errors.length, 1);
  assert.match(parsed.errors[0].message, /上限/);
  assert.equal(parsed.errors[0].line, MAX_CUSTOM_RULES + 1);
});

test('buildCustomDnrRules 生成正确结构与不重叠的 ID 段', () => {
  const parsed = parseCustomRules(
    ['||ads.example.com^', '/ads/banner.js', '@@example.com', '@@||example.com/ok.js'].join('\n')
  );
  const rules = buildCustomDnrRules(parsed.entries);
  assert.equal(rules.length, 4);

  const [blockDomain, blockPattern, allowDomain, allowPattern] = rules;

  assert.equal(blockDomain.id, RULE_ID.customBlockStart);
  assert.equal(blockDomain.priority, 1);
  assert.deepEqual(blockDomain.action, { type: 'block' });
  assert.deepEqual(blockDomain.condition, {
    requestDomains: ['ads.example.com'],
    resourceTypes: [...SUBRESOURCE_TYPES],
  });

  assert.equal(blockPattern.id, RULE_ID.customBlockStart + 1);
  assert.deepEqual(blockPattern.condition, {
    urlFilter: '/ads/banner.js',
    resourceTypes: [...SUBRESOURCE_TYPES],
  });

  assert.equal(allowDomain.id, RULE_ID.customAllowStart);
  assert.equal(allowDomain.priority, 100);
  assert.deepEqual(allowDomain.action, { type: 'allow' });
  assert.deepEqual(allowDomain.condition, {
    requestDomains: ['example.com'],
    resourceTypes: [...ALL_RESOURCE_TYPES],
  });

  assert.equal(allowPattern.id, RULE_ID.customAllowStart + 1);
  assert.deepEqual(allowPattern.condition, {
    urlFilter: '||example.com/ok.js',
    resourceTypes: [...ALL_RESOURCE_TYPES],
  });

  for (const rule of rules) {
    assert.ok(rule.id >= 1);
    assert.ok(!rule.condition.resourceTypes.includes('main_frame') || rule.action.type === 'allow');
  }
  assert.ok(blockDomain.condition.resourceTypes.every((type) => type !== 'main_frame'));
});

test('IDs 不超出所声明的保留区间', () => {
  const lines = [];
  for (let i = 0; i < MAX_CUSTOM_RULES; i += 1) {
    lines.push(`b${i}.example.com`);
    lines.push(`@@a${i}.example.com`);
  }
  const parsed = parseCustomRules(lines.join('\n'));
  const rules = buildCustomDnrRules(parsed.entries);
  const blockIds = rules.filter((rule) => rule.action.type === 'block').map((rule) => rule.id);
  const allowIds = rules.filter((rule) => rule.action.type === 'allow').map((rule) => rule.id);
  assert.equal(blockIds.length, MAX_CUSTOM_RULES);
  assert.equal(allowIds.length, MAX_CUSTOM_RULES);
  assert.ok(Math.min(...blockIds) === RULE_ID.customBlockStart);
  assert.ok(Math.max(...blockIds) <= RULE_ID.customBlockEnd);
  assert.ok(Math.min(...allowIds) === RULE_ID.customAllowStart);
  assert.ok(Math.max(...allowIds) <= RULE_ID.customAllowEnd);
});

test('buildCustomDnrRules 对畸形输入保持健壮', () => {
  assert.deepEqual(buildCustomDnrRules(null), []);
  assert.deepEqual(buildCustomDnrRules([null, {}, { action: 'block', kind: 'domain', value: '' }]), []);
});

test('buildAllowlistRules 生成 allowAllRequests 白名单并去重、规范化', () => {
  const rules = buildAllowlistRules([
    'https://www.Example.com/path',
    'example.com',
    'sub.example.org',
    'localhost',
    'not a domain',
    'ftp://files.example.com',
    '',
  ]);
  assert.equal(rules.length, 3);
  assert.deepEqual(rules[0], {
    id: RULE_ID.allowlistStart,
    priority: 1000,
    action: { type: 'allowAllRequests' },
    condition: {
      requestDomains: ['example.com'],
      resourceTypes: ['main_frame', 'sub_frame'],
    },
  });
  assert.equal(rules[1].id, RULE_ID.allowlistStart + 1);
  assert.deepEqual(rules[1].condition.requestDomains, ['sub.example.org']);
  assert.equal(rules[2].id, RULE_ID.allowlistStart + 2);
  assert.deepEqual(rules[2].condition.requestDomains, ['localhost']);
});

test('buildAllowlistRules 遵守数量上限且 ID 不越界', () => {
  const sites = [];
  for (let i = 0; i < MAX_ALLOWLIST_SITES + 20; i += 1) sites.push(`s${i}.example.com`);
  const rules = buildAllowlistRules(sites);
  assert.equal(rules.length, MAX_ALLOWLIST_SITES);
  assert.ok(rules.every((rule) => rule.id >= RULE_ID.allowlistStart && rule.id <= RULE_ID.allowlistEnd));
  assert.equal(rules[rules.length - 1].id, RULE_ID.allowlistStart + MAX_ALLOWLIST_SITES - 1);
});

test('DNR ID 区间与静态规则 ID 互不冲突', () => {
  // 静态规则的 id 从 1 开始（每个规则集内部独立）；动态规则白名单从 1 开始但属于不同 ruleset，
  // 这里验证动态规则内部各区间互不重叠。
  assert.ok(RULE_ID.allowlistEnd < RULE_ID.customAllowStart);
  assert.ok(RULE_ID.customAllowEnd < RULE_ID.customBlockStart);
  assert.ok(RULE_ID.customBlockStart + MAX_CUSTOM_RULES - 1 <= RULE_ID.customBlockEnd);
  assert.ok(RULE_ID.customAllowStart + MAX_CUSTOM_RULES - 1 <= RULE_ID.customAllowEnd);
  assert.ok(RULE_ID.customBlockEnd < RULE_ID.mediaBlockStart);
});

test('buildMediaBlockRules 生成图片音视频类型规则与视频文件扩展名规则', () => {
  assert.deepEqual(MEDIA_BLOCK_RESOURCE_TYPES, ['image', 'media']);
  const rules = buildMediaBlockRules();
  assert.equal(rules.length, 2);

  const [typeRule, fileRule] = rules;
  assert.deepEqual(typeRule, {
    id: RULE_ID.mediaBlockStart,
    priority: 1,
    action: { type: 'block' },
    condition: { resourceTypes: ['image', 'media'] },
  });
  assert.deepEqual(fileRule, {
    id: RULE_ID.mediaBlockStart + 1,
    priority: 1,
    action: { type: 'block' },
    condition: {
      regexFilter: MEDIA_BLOCK_FILE_PATTERN,
      isUrlFilterCaseSensitive: false,
      resourceTypes: [...SUBRESOURCE_TYPES],
    },
  });

  for (const rule of rules) {
    assert.ok(rule.id >= RULE_ID.mediaBlockStart && rule.id <= RULE_ID.mediaBlockEnd);
    assert.ok(rule.id > RULE_ID.customBlockEnd, '不应与自定义规则 ID 重叠');
    assert.ok(rule.priority < 100, '应低于自定义放行规则，便于用户按需放行');
    assert.ok(!rule.condition.resourceTypes.includes('main_frame'), '不应拦截主文档导航');
  }

  // 扩展名正则应命中常见视频 / 流媒体地址，且不误伤普通页面与脚本
  const pattern = new RegExp(MEDIA_BLOCK_FILE_PATTERN, 'i');
  for (const url of [
    'https://cdn.example.com/video.mp4',
    'https://cdn.example.com/video.mp4?token=1',
    'https://cdn.example.com/clip.MP4',
    'https://cdn.example.com/hls/index.m3u8',
    'https://cdn.example.com/dash/manifest.mpd',
    'https://cdn.example.com/seg/0001.m4s',
    'https://cdn.example.com/movie.webm#t=10',
  ]) {
    assert.ok(pattern.test(url), `应匹配 ${url}`);
  }
  for (const url of [
    'https://example.com/page.html',
    'https://example.com/app.ts',
    'https://example.com/assets/app.js',
    'https://example.com/mp4-info',
    'https://example.com/?q=mp4',
  ]) {
    assert.ok(!pattern.test(url), `不应匹配 ${url}`);
  }
});
