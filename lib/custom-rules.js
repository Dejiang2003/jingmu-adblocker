/**
 * 自定义网络规则的解析与 DNR（declarativeNetRequest）规则生成。
 *
 * 支持的语法（精简的 Adblock 风格子集）：
 *   ! 注释 / # 注释
 *   example.com 或 ||example.com^      拦截该域名及其子域名的子资源请求
 *   /ads/banner.js 或 ||example.com/ad/*  按 URL 片段拦截（urlFilter）
 *   @@example.com 或 @@||example.com/ok.js  放行规则（优先级高于拦截）
 *
 * 不支持：$ 修饰符、## 元素隐藏语法、正则表达式规则。
 */
import {
  SUBRESOURCE_TYPES,
  ALL_RESOURCE_TYPES,
  RULE_ID,
  MEDIA_BLOCK_RESOURCE_TYPES,
  MEDIA_BLOCK_FILE_PATTERN,
  MAX_CUSTOM_RULES,
  MAX_CUSTOM_RULE_LENGTH,
  MAX_ALLOWLIST_SITES,
} from './constants.js';
import { normalizeSite } from './site.js';

const DOMAIN_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const ASCII_FILTER_RE = /^[\x21-\x7e]+$/;

/**
 * 尝试把一条规则主体解析为域名。
 * 支持 "example.com"、"*.example.com"、"||example.com^"。
 * 解析成功返回 { host, literal }；literal 表示需要使用 urlFilter 兜底
 * （IP 地址与 localhost 不适合放进 requestDomains）。
 */
function parseDomainToken(token) {
  let value = token;
  if (value.startsWith('||')) {
    value = value.slice(2);
    if (!value.endsWith('^')) return null;
    value = value.slice(0, -1);
  } else if (value.startsWith('*.')) {
    value = value.slice(2);
  }
  if (!value || value.endsWith('^')) return null;
  // 含路径分隔符、端口、查询符等一律不是纯域名；否则 "http://" + "/ads.js" 会被 URL 解析成主机 ads.js
  if (/[/:?#\\@\s]/.test(value)) return null;

  let url;
  try {
    url = new URL(`http://${value}`);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (host === 'localhost') return { host, literal: true };
  if (IPV4_RE.test(host)) return { host, literal: true };
  if (DOMAIN_RE.test(host)) return { host, literal: false };
  return null;
}

/**
 * 解析自定义规则文本。
 * @param {string} text
 * @returns {{ entries: Array<{action:'block'|'allow', kind:'domain'|'pattern', value:string, source:string}>, errors: Array<{line:number, text:string, message:string}> }}
 */
export function parseCustomRules(text) {
  const entries = [];
  const errors = [];
  const seen = new Set();
  let blockCount = 0;
  let allowCount = 0;

  const lines = String(text ?? '').split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const line = lines[i].trim();
    if (!line) continue;

    // 注释与 Adblock 文件头
    if (line.startsWith('!')) continue;
    if (/^\[adblock/i.test(line)) continue;
    if (line.startsWith('#') && !line.startsWith('##')) continue;

    const fail = (message) => {
      errors.push({ line: lineNo, text: line.slice(0, 80), message });
    };

    if (line.length > MAX_CUSTOM_RULE_LENGTH) {
      fail(`规则过长（单条上限 ${MAX_CUSTOM_RULE_LENGTH} 字符）`);
      continue;
    }
    if (line.includes('##') || line.includes('#@#') || line.includes('#$#') || line.includes('#?#')) {
      fail('不支持元素隐藏语法，请使用工具栏弹窗中的「拾取页面广告」功能');
      continue;
    }
    if (line.includes('$')) {
      fail('暂不支持 $ 修饰符，请去掉 $ 及其后的选项');
      continue;
    }
    if (/\s/.test(line)) {
      fail('规则中不能包含空格或制表符');
      continue;
    }

    let isAllow = false;
    let body = line;
    if (body.startsWith('@@')) {
      isAllow = true;
      body = body.slice(2);
    }
    if (!body) {
      fail('规则内容为空');
      continue;
    }

    const domainInfo = parseDomainToken(body);
    let entry;

    if (domainInfo) {
      if (domainInfo.literal) {
        entry = {
          action: isAllow ? 'allow' : 'block',
          kind: 'pattern',
          value: `||${domainInfo.host}^`,
          source: line,
        };
      } else {
        entry = {
          action: isAllow ? 'allow' : 'block',
          kind: 'domain',
          value: domainInfo.host,
          source: line,
        };
      }
    } else {
      const pattern = body;
      if (!ASCII_FILTER_RE.test(pattern)) {
        fail('URL 规则仅支持 ASCII 字符，中文或空格请先进行百分号编码');
        continue;
      }
      if (!/[./|*^]/.test(pattern) || !/[a-z0-9]/i.test(pattern)) {
        fail('规则过于宽泛，请至少包含域名或路径，例如 /ads/ 或 example.com');
        continue;
      }
      entry = {
        action: isAllow ? 'allow' : 'block',
        kind: 'pattern',
        value: pattern,
        source: line,
      };
    }

    const key = `${entry.action}:${entry.kind}:${entry.value}`;
    if (seen.has(key)) continue;

    if (entry.action === 'allow') {
      if (allowCount >= MAX_CUSTOM_RULES) {
        fail(`放行规则数量已达上限（${MAX_CUSTOM_RULES} 条）`);
        continue;
      }
      allowCount += 1;
    } else {
      if (blockCount >= MAX_CUSTOM_RULES) {
        fail(`拦截规则数量已达上限（${MAX_CUSTOM_RULES} 条）`);
        continue;
      }
      blockCount += 1;
    }

    seen.add(key);
    entries.push(entry);
  }

  return { entries, errors };
}

/** 把解析后的自定义规则转换为动态 DNR 规则。 */
export function buildCustomDnrRules(entries) {
  const rules = [];
  let allowIndex = 0;
  let blockIndex = 0;

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry.value !== 'string' || !entry.value) continue;

    if (entry.action === 'allow') {
      if (allowIndex >= MAX_CUSTOM_RULES) continue;
      const condition =
        entry.kind === 'domain'
          ? { requestDomains: [entry.value], resourceTypes: [...ALL_RESOURCE_TYPES] }
          : { urlFilter: entry.value, resourceTypes: [...ALL_RESOURCE_TYPES] };
      rules.push({
        id: RULE_ID.customAllowStart + allowIndex,
        priority: 100,
        action: { type: 'allow' },
        condition,
      });
      allowIndex += 1;
    } else {
      if (blockIndex >= MAX_CUSTOM_RULES) continue;
      const condition =
        entry.kind === 'domain'
          ? { requestDomains: [entry.value], resourceTypes: [...SUBRESOURCE_TYPES] }
          : { urlFilter: entry.value, resourceTypes: [...SUBRESOURCE_TYPES] };
      rules.push({
        id: RULE_ID.customBlockStart + blockIndex,
        priority: 1,
        action: { type: 'block' },
        condition,
      });
      blockIndex += 1;
    }
  }

  return rules;
}

/**
 * 生成「屏蔽所有图片与视频」的动态规则（两条）：
 *   1. 按资源类型：不带 URL 条件，匹配所有站点上的 image（图片、CSS 背景图、图标）
 *      与 media（音视频）请求。
 *   2. 按视频文件扩展名：匹配经由 fetch / XHR（MSE）拉取的 HLS / DASH / MP4 等视频分片，
 *      这类请求的资源类型是 xmlhttprequest，第一条规则拦不到。
 * 优先级均为 1，因此站点白名单（allowAllRequests，1000）与自定义放行规则（100）仍可覆盖；
 * 不包含 main_frame，直接打开图片 / 视频地址不会被拦成空白页。
 */
export function buildMediaBlockRules() {
  return [
    {
      id: RULE_ID.mediaBlockStart,
      priority: 1,
      action: { type: 'block' },
      condition: { resourceTypes: [...MEDIA_BLOCK_RESOURCE_TYPES] },
    },
    {
      id: RULE_ID.mediaBlockStart + 1,
      priority: 1,
      action: { type: 'block' },
      condition: {
        regexFilter: MEDIA_BLOCK_FILE_PATTERN,
        isUrlFilterCaseSensitive: false,
        resourceTypes: [...SUBRESOURCE_TYPES],
      },
    },
  ];
}

/**
 * 为白名单站点生成 allowAllRequests 规则：
 * 站点的主文档 / 子框架匹配后，该文档及其所有子请求都被放行
 * （优先级 1000，高于静态规则与自定义规则）。
 */
export function buildAllowlistRules(sites) {
  const rules = [];
  const seen = new Set();

  for (const raw of Array.isArray(sites) ? sites : []) {
    if (rules.length >= MAX_ALLOWLIST_SITES) break;
    const site = normalizeSite(raw);
    if (!site || seen.has(site)) continue;
    seen.add(site);
    rules.push({
      id: RULE_ID.allowlistStart + rules.length,
      priority: 1000,
      action: { type: 'allowAllRequests' },
      condition: { requestDomains: [site], resourceTypes: ['main_frame', 'sub_frame'] },
    });
  }

  return rules;
}
