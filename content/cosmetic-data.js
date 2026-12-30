/**
 * 净幕 · 元素隐藏选择器清单（本地静态数据）
 *
 * generic：在所有网站生效，只保留指向明确的广告位选择器。
 * sites  ：按站点生效；键可以写成 "a.com|b.com" 表示多个域名共用同一组选择器，
 *          匹配当前主机名或其子域名（www 会被忽略）。
 *
 * 选择器随网站改版可能失效；可在 content.js 的 CSSStyleSheet 注入阶段自动跳过无效项。
 */
globalThis.JINGMU_COSMETIC = Object.freeze({
  generic: Object.freeze([
    'ins.adsbygoogle',
    '.adsbygoogle',
    '[id^="google_ads_iframe"]',
    'iframe[name^="google_ads_iframe"]',
    'iframe[src*="doubleclick.net"]',
    'iframe[src*="googlesyndication.com"]',
    'iframe[src*="googleadservices.com"]',
    'iframe[src*="amazon-adsystem.com"]',
    'iframe[src*="adsafeprotected.com"]',
    'iframe[src*="criteo"]',
    '[data-ad-client]',
    '[data-ad-slot]',
    '[data-ad-unit]',
    '[data-ad-unit-id]',
    '[data-google-query-id]',
    '[id*="div-gpt-ad"]',
    '[aria-label="Advertisement"]',
    '[aria-label="广告"]',
    '.ad-banner',
    '.ad-container',
    '.ad-wrapper',
    '.ad-slot',
    '.ad-unit',
    '.ad-placement',
    '.ads-container',
    '.ads-wrapper',
    '.advertisement',
    '.advertising',
    '.dfp-ad',
    '.google-ad',
    '.banner-ad',
    '.sponsored-ad',
    '[id^="taboola-"]',
    '.trc_rbox_container',
    '.OUTBRAIN',
  ]),

  sites: Object.freeze({
    'youtube.com|youtube-nocookie.com': Object.freeze([
      'ytd-display-ad-renderer',
      'ytd-ad-slot-renderer',
      'ytd-in-feed-ad-layout-renderer',
      'ytd-banner-promo-renderer',
      'ytd-statement-banner-renderer',
      'ytd-brand-video-shelf-renderer',
      'ytd-brand-video-singleton-renderer',
      'ytd-promoted-sparkles-web-renderer',
      'ytd-promoted-sparkles-text-search-renderer',
      'ytd-promoted-video-renderer',
      'ytd-companion-slot-renderer',
      'ytd-action-companion-ad-renderer',
      'ytd-player-legacy-desktop-watch-ads-renderer',
      'ytmusic-mealbar-promo-renderer',
      'ytmusic-statement-banner-renderer',
      '#player-ads',
      '#masthead-ad',
      '.ytp-ad-overlay-slot',
      '.ytp-ad-overlay-container',
    ]),

    'bilibili.com': Object.freeze([
      '.bili-video-card:has(.bili-video-card__info--ad)',
      '.video-page-special-card-small',
      '.video-card-ad-small',
      '.slide-ad-exp',
      '.ad-floor-exp',
      '.pop-live-small-mode',
      '#slide_ad',
    ]),

    'zhihu.com': Object.freeze([
      '.TopstoryItem--advertCard',
      '.AdvertCard',
      '.KfeCollection-PcAdCard',
      '.KfeCollection-AdvertCard',
      '.KfeCollection-AdLink',
    ]),

    'weibo.com': Object.freeze([
      '[action-type="feed_list_ad"]',
      '.WB_card_ad',
      '[adid]',
    ]),

    'baidu.com': Object.freeze([
      '.ec_tuiguang',
      '.ec_tuiguang_pplink',
      '[data-tuiguang]',
      '[data-placeid]',
    ]),

    'google.com|google.com.hk|google.com.tw|google.com.sg|google.com.au|google.co.jp|google.co.uk|google.co.kr|google.de|google.fr|google.es|google.it|google.nl|google.ca':
      Object.freeze([
        '#tads',
        '#tadsb',
        '#bottomads',
        '#tvcap',
        '[data-text-ad]',
        '.commercial-unit-desktop-top',
        '.commercial-unit-desktop-rhs',
        '.cu-container',
        '.uEierd',
      ]),

    'bing.com': Object.freeze([
      '#b_ad',
      'li.b_ad',
      '.b_adLastChild',
    ]),

    'amazon.com|amazon.cn|amazon.co.jp|amazon.co.uk|amazon.de|amazon.fr|amazon.ca|amazon.it|amazon.es|amazon.in|amazon.com.au|amazon.com.br|amazon.com.mx|amazon.nl|amazon.se|amazon.pl|amazon.sg|amazon.ae|amazon.sa|amazon.com.tr|amazon.com.be':
      Object.freeze([
        '.AdHolder',
        '[data-component-type="sponsoredResults"]',
        '#sponsored-products-dp_feature_div',
        '[id^="sp_detail"]',
        '[data-adfeedbackdetails]',
      ]),

    'twitter.com|x.com': Object.freeze([
      '[data-testid="placementTracking"]',
    ]),

    'reddit.com': Object.freeze([
      'shreddit-ad-post',
      '[data-testid="promoted-post"]',
      '.promotedlink',
    ]),
  }),
});
