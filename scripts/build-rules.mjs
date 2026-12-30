/**
 * 生成 rules/*.json（declarativeNetRequest 静态规则集）。
 * 用法：node scripts/build-rules.mjs
 *
 * 每条规则只做一件事，方便审阅与删改：
 *   - domain 规则：按 requestDomains 拦截（含子域名）
 *   - filter 规则：按 urlFilter 拦截
 * 所有规则都只拦截子资源，不拦截主文档导航。
 */
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUBRESOURCE_TYPES } from '../lib/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const RULESETS = {
  ads: {
    domains: [
      'doubleclick.net',
      'googlesyndication.com',
      'googleadservices.com',
      'adservice.google.com',
      'googletagservices.com',
      '2mdn.net',
      'adnxs.com',
      'adsrvr.org',
      'amazon-adsystem.com',
      'adsafeprotected.com',
      'moatads.com',
      'criteo.com',
      'criteo.net',
      'taboola.com',
      'outbrain.com',
      'pubmatic.com',
      'rubiconproject.com',
      'openx.net',
      'casalemedia.com',
      'adform.net',
      'smartadserver.com',
      'media.net',
      'revcontent.com',
      'mgid.com',
      'zergnet.com',
      'propellerads.com',
      'popads.net',
      'popcash.net',
      'onclickads.net',
      'bidvertiser.com',
      'adcash.com',
      'yieldmo.com',
      'gumgum.com',
      'spotxchange.com',
      'teads.tv',
      'sharethrough.com',
      'triplelift.com',
      'advertising.com',
      'adtech.de',
      'adtechus.com',
      'serving-sys.com',
      'flashtalking.com',
      'simpli.fi',
      'adroll.com',
      'ads-twitter.com',
      'ads.linkedin.com',
      'adsterra.com',
      'adskeeper.com',
      'adskeeper.co.uk',
      // 国际：程序化广告交易 / SSP / 头部竞价 / 再营销
      'indexww.com',
      'bidswitch.net',
      'rtbhouse.com',
      'sonobi.com',
      'districtm.io',
      'yieldlab.net',
      'adition.com',
      '1rx.io',
      'rhythmone.com',
      'smaato.net',
      // 国际：广告联盟 / 原生广告 / 网盟变现
      'sovrn.com',
      'lijit.com',
      'viglink.com',
      'skimresources.com',
      'mediavine.com',
      'adthrive.com',
      'tribalfusion.com',
      'exponential.com',
      'zemanta.com',
      'ligatus.com',
      'dianomi.com',
      'content.ad',
      'postrelease.com',
      // 国际：弹窗 / 弹底 / 联盟广告网络
      'hilltopads.net',
      'clickadu.com',
      'galaksion.com',
      'adsupply.com',
      // 国际：视频广告与广告验证
      'innovid.com',
      'tremorhub.com',
      'springserve.com',
      'primis.tech',
      'connatix.com',
      'unrulymedia.com',
      'fwmrm.net',
      'stickyadstv.com',
      'yumenetworks.com',
      'doubleverify.com',
      // 国际：综合广告服务与移动广告平台
      'ads.yahoo.com',
      'sizmek.com',
      'inmobi.com',
      'applovin.com',
      'mintegral.com',
    ],
    filters: ['||google.com/pagead/'],
  },
  trackers: {
    domains: [
      'google-analytics.com',
      'scorecardresearch.com',
      'quantserve.com',
      'quantcount.com',
      'hotjar.com',
      'mouseflow.com',
      'fullstory.com',
      'clarity.ms',
      'mixpanel.com',
      'api.segment.io',
      'cdn.segment.com',
      'api.amplitude.com',
      'cdn.amplitude.com',
      'heap.io',
      'heapanalytics.com',
      'omniture.com',
      'omtrdc.net',
      'demdex.net',
      'everesttech.net',
      'krxd.net',
      'bluekai.com',
      'rlcdn.com',
      'agkn.com',
      'mathtag.com',
      'turn.com',
      'tapad.com',
      'crwdcntrl.net',
      'statcounter.com',
      'histats.com',
      'bat.bing.com',
      'ct.pinterest.com',
      'analytics.tiktok.com',
      'luckyorange.com',
      'smartlook.com',
      // 国际：数据管理平台（DMP）、身份图谱与转化追踪
      '2o7.net',
      'flurry.com',
      'exelator.com',
      'adsymptotic.com',
      'id5-sync.com',
      'liadm.com',
      'tr.snapchat.com',
    ],
    filters: [
      '||facebook.com/tr^',
      '||connect.facebook.net/*/fbevents.js',
      '||googletagmanager.com/gtag/js',
      '||snap.licdn.com/li.lms-analytics',
      '||static.ads-twitter.com/uwt.js',
      '||analytics.twitter.com/i/adsct',
      '||sc-static.net/scevent.min.js',
    ],
  },
  china: {
    domains: [
      'cpro.baidustatic.com',
      'pos.baidu.com',
      'cpro.baidu.com',
      'mobads.baidu.com',
      'union.baidu.com',
      'hm.baidu.com',
      'gdt.qq.com',
      'pgdt.qq.com',
      'adsmind.gdtimg.com',
      'adsmind.apdcdn.tc.qq.com',
      'tanx.com',
      'atanx.alicdn.com',
      'alimama.com',
      'mediav.com',
      'ipinyou.com',
      'allyes.com',
      'miaozhen.com',
      'admaster.com.cn',
      'mmstat.com',
      'cnzz.com',
      '51.la',
      'union.360.cn',
      'e.360.cn',
      'ad.xiaomi.com',
      'ad.mi.com',
      'ads.xunlei.com',
      'sax.sina.com.cn',
      'saxn.sina.com.cn',
      'sinaads.sina.com.cn',
      'ad.weibo.com',
      'cm.bilibili.com',
      // 国内：百度联盟 / 百度统计与点击追踪
      'afd.baidustatic.com',
      'e.baidu.com',
      'eclick.baidu.com',
      // 国内：腾讯广告、腾讯分析（MTA）与统计脚本
      'e.qq.com',
      'pingjs.qq.com',
      'tajs.qq.com',
      'mta.qq.com',
      // 国内：阿里妈妈、淘宝/阿里 analytics 与直通车追踪
      'adash.m.taobao.com',
      'adashx.m.taobao.com',
      'simba.taobao.com',
      // 国内：友盟统计、亿起发、AdView、有米、京东联盟、搜狐/豆瓣广告
      'alog.umeng.com',
      'chanet.com.cn',
      'adview.cn',
      'youmi.net',
      'union.jd.com',
      'ads.sohu.com',
      'erebor.douban.com',
    ],
    filters: [],
  },
};

function buildRuleset({ domains, filters }) {
  const rules = [];
  let id = 1;

  for (const domain of domains) {
    rules.push({
      id: id++,
      priority: 1,
      action: { type: 'block' },
      condition: {
        requestDomains: [domain],
        resourceTypes: [...SUBRESOURCE_TYPES],
      },
    });
  }

  for (const urlFilter of filters) {
    rules.push({
      id: id++,
      priority: 1,
      action: { type: 'block' },
      condition: {
        urlFilter,
        resourceTypes: [...SUBRESOURCE_TYPES],
      },
    });
  }

  return rules;
}

await mkdir(path.join(ROOT, 'rules'), { recursive: true });
for (const [id, definition] of Object.entries(RULESETS)) {
  const rules = buildRuleset(definition);
  const target = path.join(ROOT, 'rules', `${id}.json`);
  // declarativeNetRequest 静态规则集文件必须是顶层 JSON 数组
  await writeFile(target, `${JSON.stringify(rules, null, 2)}\n`, 'utf8');
  console.log(`写入 ${path.relative(ROOT, target)}（${rules.length} 条规则）`);
}
