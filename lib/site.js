/**
 * 站点与域名的规范化工具。
 */

// 每一段标签以字母数字开头结尾，可含连字符；至少两段（必须带点）。
// 支持 punycode（xn--...）形式的国际化域名。
const DOMAIN_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

// 浏览器禁止扩展注入脚本 / 无法正常拦截的页面。
function isRestrictedPage(hostname, pathname) {
  if (hostname === 'chromewebstore.google.com') return true;
  if (hostname === 'chrome.google.com' && pathname.startsWith('/webstore')) return true;
  if (hostname === 'microsoftedge.microsoft.com' && pathname.startsWith('/addons')) return true;
  if (hostname === 'addons.mozilla.org') return true;
  return false;
}

function cleanHostname(hostname) {
  let host = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  if (host.startsWith('www.')) host = host.slice(4);
  return host;
}

/**
 * 把用户输入（域名、带 www 的主机名或完整网址）规范化为站点键。
 * 规则：小写、去掉末尾的点、去掉开头的 www.、IDN 转 punycode。
 * 无效输入返回 null。
 */
export function normalizeSite(input) {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw || raw.length > 2048) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return null;

  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (url.username || url.password) return null;

  const host = cleanHostname(url.hostname);
  if (!host) return null;
  if (host === 'localhost') return host;
  if (IPV4_RE.test(host)) return null;
  if (!DOMAIN_RE.test(host)) return null;
  return host;
}

/** 把主机名转成归一化站点键（用于内容脚本判断当前站点）。 */
export function siteKeyFromHostname(hostname) {
  return cleanHostname(hostname);
}

/**
 * 判断主机名是否被白名单中的某一项覆盖（该项自身或其子域名）。
 * 与 DNR requestDomains 的匹配语义保持一致：加入 example.com 会同时放行 sub.example.com。
 */
export function isSiteAllowlisted(allowlist, host) {
  if (!Array.isArray(allowlist)) return false;
  const target = normalizeSite(host);
  if (!target) return false;
  for (const item of allowlist) {
    const site = normalizeSite(item);
    if (!site) continue;
    if (target === site || target.endsWith(`.${site}`)) return true;
  }
  return false;
}

/**
 * 解析当前标签页地址，供弹窗判断是否可拦截。
 * 返回 { supported, host, rawHost, reason }。
 * reason: 'missing' | 'invalid' | 'protocol' | 'store' | null
 */
export function getPageInfo(urlString) {
  if (typeof urlString !== 'string' || !urlString) {
    return { supported: false, host: null, rawHost: null, reason: 'missing' };
  }

  let url;
  try {
    url = new URL(urlString);
  } catch {
    return { supported: false, host: null, rawHost: null, reason: 'invalid' };
  }

  const rawHost = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (!/^https?:$/.test(url.protocol)) {
    return { supported: false, host: null, rawHost: rawHost || null, reason: 'protocol' };
  }

  const host = cleanHostname(rawHost);
  if (isRestrictedPage(rawHost, url.pathname)) {
    return { supported: false, host: host || null, rawHost, reason: 'store' };
  }

  if (host === 'localhost') {
    return { supported: true, host, rawHost, reason: null };
  }
  if (IPV4_RE.test(host) || !DOMAIN_RE.test(host)) {
    return { supported: false, host: null, rawHost, reason: 'invalid' };
  }
  return { supported: true, host, rawHost, reason: null };
}
