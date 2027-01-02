# 净幕 · 本地广告拦截器

在浏览器本地运行的 Manifest V3 广告拦截扩展：用浏览器内置的 `declarativeNetRequest` 引擎拦截广告与追踪请求，用内容脚本隐藏页面广告位，并支持按站点放行、自定义网络规则和可视化「元素拾取」。

- **完全本地**：没有远程服务器、账号、遥测或第三方依赖；规则、设置、统计数据全部保存在浏览器本地存储中。
- **开箱即用**：无需构建、无需 `npm install`，直接以「加载已解压的扩展程序」方式加载本目录即可。
- **适用浏览器**：Microsoft Edge / Google Chrome（Chromium 116+）。

> **版权与授权声明**：本项目采用严格的非商业许可，**禁止任何形式的商业使用**，并**禁止任何未获授权的项目访问或使用本项目**，也禁止将本项目用于访问未获授权的网站、系统或项目。完整条款见 [LICENSE](LICENSE) 与 [LEGAL.md](LEGAL.md)。

<p align="center">
  <img src="docs/screenshots/popup-light.png" width="330" alt="弹窗：浅色主题">
  <img src="docs/screenshots/popup-dark.png" width="330" alt="弹窗：深色主题">
</p>

![设置页（浅色主题）](docs/screenshots/options-light.png)

---

## 安装（本地加载）

### Microsoft Edge

1. 地址栏打开 `edge://extensions/`。
2. 打开左下角的 **开发人员模式**。
3. 点击 **加载解压缩的扩展**，选择本目录：`D:\个人项目\浏览器插件项目\jingmu-adblocker`。
4. 在扩展列表中把「净幕」固定到工具栏，方便查看拦截统计和使用元素拾取。

### Google Chrome

1. 地址栏打开 `chrome://extensions/`。
2. 打开右上角的 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择同一目录：`D:\个人项目\浏览器插件项目\jingmu-adblocker`。

### 更新扩展

修改代码、规则或图标后，在扩展管理页点击「净幕」卡片上的 **重新加载**，然后刷新已打开的网页。安装扩展之前就已经打开的标签页，需要刷新一次才会注入内容脚本（元素拾取也会随之可用）。

> 安装时浏览器会提示「读取和更改所有网站上的数据」。这是内容脚本（隐藏广告位、元素拾取）与网络规则所需的权限；扩展不包含任何远程请求，所有数据只保存在本机。

---

## 功能

| 功能 | 说明 |
| --- | --- |
| 网络请求拦截 | 3 个静态规则集共 188 条规则：通用广告网络 92 条（91 个域名 + 1 条 URL 规则）、隐私追踪 48 条（41 个域名 + 7 条 URL 规则）、中文站点广告 48 条（均为域名规则）；既覆盖 DoubleClick、Google AdSense、Criteo、Taboola、Amazon Ads，也新增了 Index Exchange、BidSwitch、RTB House、Mediavine、Sovrn、FreeWheel、Sizmek 等国际广告与追踪来源，以及百度联盟、腾讯广点通 / 腾讯分析、阿里妈妈、淘宝 analytics、友盟、京东联盟、搜狐 / 豆瓣广告等国内来源 |
| 广告位隐藏 | 通用 CSS 选择器 + 10 组站点专用规则（YouTube、哔哩哔哩、知乎、微博、百度、Google、Bing、Amazon、X/Twitter、Reddit）；使用 `MutationObserver` 处理动态插入的内容 |
| 元素拾取 | 在工具栏弹窗（或页面右键菜单）启动后，悬停高亮元素，`↑` / `↓` 切换父级，单击隐藏并保存为当前站点的 CSS 规则，`Esc` 取消 |
| 站点白名单 | 按域名放行：加入 `example.com` 会同时放行它的子域名；白名单通过 DNR `allowAllRequests` 在网络层放行，内容脚本也会同步停止隐藏 |
| 总开关与分类开关 | 总开关关闭后立即卸载全部静态规则与动态规则，并停止页面隐藏；三个规则分类可独立开关 |
| 屏蔽图片与视频 | 可随时开启 / 关闭（弹窗与设置页均可切换，默认关闭）。开启后通过两条 DNR 动态规则拦截：ID `20000` 按资源类型拦截所有 `image` / `media` 请求，ID `20001` 按扩展名（`m3u8` / `mpd` / `mp4` / `m4s` / `webm` 等）拦截经由 fetch / XHR（MSE）拉取的视频文件与流媒体分片；内容脚本同时隐藏页面中已加载的 `<img>` 与 `<video>`（含 Shadow DOM 内的开放 shadowRoot），并用内联 `!important` 隐藏 `<video>`、暂停所有 `<video>` / `<audio>` 的播放。白名单站点与自定义放行规则仍可放行，主文档导航不受影响。`media` 类型也包含音频，且被拦截的图片在关闭开关后需刷新页面重新加载 |
| 自定义网络规则 | 支持精简的 Adblock 风格语法，保存前实时校验并给出逐行错误提示 |
| 统计与角标 | 工具栏图标角标显示当前标签页拦截数量；弹窗显示今日拦截、本页拦截与来源域名；设置页显示今日 / 累计数据，可两步确认清空 |
| 隐私 | 不加载远程字体、图标、favicon 或脚本；统计只记录被拦截请求的域名与数量，不保存浏览历史 |
| 界面 | 弹窗与设置页均适配浅色 / 深色主题及窄屏 |

真实站点上，Chrome / Edge 的扩展管理页、内置页面（`chrome://`、`edge://`）和扩展商店无法注入内容脚本，扩展会明确提示「当前页面不支持拦截」。

---

## 使用说明

### 弹窗

点击工具栏的「净幕」图标：

- **右上角开关**：拦截总开关。
- **今日已拦截**：今日网络请求拦截数 + 隐藏广告位数；右上角小标签显示当前页面合计。
- **当前网站卡片**：显示站点状态（保护中 / 已在本站放行 / 等待总开关开启 / 当前页面不支持拦截）；右侧开关控制「在此网站拦截」，关闭即把当前站点加入白名单。
- **屏蔽图片与视频**：一键开关所有图片与视频的屏蔽，设置与设置页的「屏蔽所有图片与视频」同步。
- **拾取页面广告**：点击后弹窗关闭，进入页面元素拾取模式。
- **规则与设置**：打开完整设置页。
- **本页拦截来源**：当前页面被拦截次数最多的域名，以及被隐藏的广告位数量。

### 元素拾取

1. 打开要处理的网页，点击工具栏图标 → **拾取页面广告**（也可以在页面空白处右键 → **净幕：拾取并隐藏页面元素**）。
2. 移动鼠标，青色边框会框出将要隐藏的元素，浮层显示元素标签 / id / class。
3. 如果框住的是文字而不是整个广告卡片，按 `↑` 选中父级容器（`↓` 可退回）；按 `Esc` 取消。
4. 单击要隐藏的元素：元素会立即隐藏，并生成尽量短且唯一的 CSS 选择器（优先 `#id`，否则是带 class 的层级路径或 `:nth-of-type` 路径），保存为当前站点的隐藏规则。
5. 规则保存在 `chrome.storage.local`，在设置页的 **元素拾取规则** 中可以查看和删除；同一元素再次出现时会自动隐藏。

> 拾取规则按域名保存，对子域名同样生效。如果目标元素在 iframe 内，需要在 iframe 内通过右键菜单拾取（弹窗按钮只作用于顶层页面）。

### 设置页

- **防护设置**：总开关、三个规则分类与「屏蔽所有图片与视频」的开关。分类关闭后，对应静态规则集会被立即停用；图片与视频屏蔽开启后会立即添加（关闭后移除）一条动态拦截规则，页面样式也会即时更新。
- **站点白名单**：输入域名或完整网址添加白名单，自动忽略 `www.` 与路径；列表中的站点可随时移除。
- **自定义网络规则**：编辑、校验、保存自定义规则；「还原」回到上次保存的内容。
- **元素拾取规则**：查看、删除拾取生成的隐藏规则。
- **统计数据**：今日网络请求、今日隐藏广告位、今日合计与累计拦截；「清空统计」需在 3.5 秒内再次点击确认。

---

## 自定义网络规则语法

每行一条规则，保存在本地并由 `lib/custom-rules.js` 解析为 DNR 动态规则。

| 写法 | 示例 | 作用 |
| --- | --- | --- |
| 纯域名 / 域名锚点 | `example.com`、`*.example.com`、`||example.com^` | 拦截发往该域名及其子域名的子资源请求（`requestDomains`） |
| URL 片段 / 通配符 | `/ads.js`、`/ads/banner.js`、`||example.com/ad/*` | 按 `urlFilter` 拦截：URL 中包含该片段即命中，支持 `*`、`||` 等 DNR 语法 |
| 放行 | `@@example.com`、`@@||example.com/ok.js` | 放行匹配的请求，优先级 100，高于拦截规则 |
| 注释 | `! 说明`、`# 说明` | 整行注释；`[Adblock Plus 2.0]` 文件头也会被忽略 |

示例：

```text
! 我的自定义规则
||ads.example.com^
example.org
/ads/banner.js
||tracker.example.net/pixel/*
@@||example.com/ok.js
```

行为与限制：

- 域名规则与 URL 规则都**只拦截子资源**（脚本、图片、XHR、iframe 等），不拦截主文档导航，避免直接打开某个域名时出现空白页。
- `@@example.com` 只放行「发往 `example.com` 的请求」，不是整站白名单；整站放行请使用「站点白名单」。
- 自定义域名规则按输入原样匹配（`www.example.com` 不会自动扩展到 `example.com`）；而站点白名单会自动忽略 `www.` 并覆盖子域名。
- 暂不支持 `$` 修饰符（如 `$third-party`、`$domain=`）、正则规则与 `##` 元素隐藏语法；遇到这些写法会报错并阻止保存。
- 拦截与放行规则各最多 1500 条，单条最长 512 字符，整段文本最长 120000 字符；URL 规则仅支持 ASCII 字符（中文请先百分号编码）；纯域名支持国际化域名并自动转 punycode。
- 过于宽泛的写法（如 `ads`、`*`）会被拒绝，避免误伤整个网页。

---

## 工作原理

```text
用户操作
  ├─ 弹窗 popup/           ─┐
  └─ 设置页 options/       ─┴─ chrome.runtime.sendMessage ─▶ background.js（Service Worker）
                                                               ├─ declarativeNetRequest 静态规则集 rules/*.json
                                                               ├─ declarativeNetRequest 动态规则：白名单 + 自定义规则 + 图片视频屏蔽
                                                               ├─ onRuleMatchedDebug → 统计（storage.session 按标签页，storage.local 按天）
                                                               └─ chrome.storage.local 设置 / 白名单 / 规则 / 隐藏规则

页面 content/content.js（隔离世界，document_start）
  ├─ 读取 storage，判断总开关与站点白名单
  ├─ Constructable Stylesheet 注入隐藏规则（无效选择器自动跳过；不支持时退回 <style>）
  ├─ MutationObserver 补扫动态节点，去重后上报隐藏数量
  ├─ 图片视频屏蔽：拦截 shadowRoot 内媒体元素 + 内联隐藏 <video> + 暂停音视频播放
  └─ 元素拾取：Shadow DOM 浮层 + 选择器生成 + ADD_COSMETIC_RULE
```

### 动态规则 ID 分区

| ID 范围 | 用途 | 优先级 |
| --- | --- | --- |
| `1 – 999` | 站点白名单 `allowAllRequests`（最多 500 个，`main_frame` + `sub_frame`） | 1000 |
| `1000 – 3999` | 自定义放行规则（`allow`，全部资源类型） | 100 |
| `10000 – 19999` | 自定义拦截规则（`block`，仅子资源） | 1 |
| `20000 – 20099` | 屏蔽所有图片与视频（`20000`：`image` + `media`；`20001`：视频文件扩展名正则，覆盖 fetch / XHR 视频分片） | 1 |
| 静态规则集 `ads` / `trackers` / `china` | 各自从 1 开始编号，全部为 `block` | 1 |

`onRuleMatchedDebug` 只把「静态规则集」、「10000+」的自定义拦截规则与「20000+」的图片视频屏蔽规则计为拦截，白名单和自定义放行不会污染统计。

### 本地存储

| 键 | 存储区 | 内容 |
| --- | --- | --- |
| `settings` | `local` | `{ enabled, rulesets: { ads, trackers, china }, blockMedia }` |
| `allowlist` | `local` | 规范化后的站点数组，如 `["example.com", "localhost"]` |
| `customRulesText` | `local` | 自定义规则原文 |
| `customCosmetic` | `local` | `[{ id, host, selector, createdAt }]`，最多 300 条 |
| `stats` | `local` | `{ date, network, cosmetic, totalNetwork, totalCosmetic }`，跨天自动清零今日值、保留累计值 |
| `tabStats` | `session` | 按标签页记录本页网络 / 隐藏计数与来源域名，标签页导航或关闭时清理 |

隐藏数量与网络计数均由页面实际行为触发：同一元素只计一次；被拾取的元素由后台记 1 次。

---

## 项目结构

```text
jingmu-adblocker/
├─ manifest.json              # MV3 清单
├─ background.js              # Service Worker：规则同步、统计、消息、右键菜单
├─ lib/
│  ├─ constants.js            # 规则集 / 资源类型 / ID 区间 / 上限等共享常量
│  ├─ custom-rules.js         # 自定义规则解析与 DNR 动态规则生成
│  ├─ settings.js             # 设置 / 统计规范化、日期与数字格式化
│  └─ site.js                 # 域名规范化、页面可拦截判断、白名单匹配
├─ content/
│  ├─ cosmetic-data.js        # 通用与站点专用隐藏选择器清单
│  └─ content.js              # 内容脚本：隐藏样式、统计上报、元素拾取
├─ popup/                     # 工具栏弹窗（HTML / CSS / JS）
├─ options/                   # 设置页（HTML / CSS / JS）
├─ rules/
│  ├─ ads.json                # 92 条：通用广告网络（91 域名 + 1 URL 规则）
│  ├─ trackers.json           # 48 条：隐私追踪（41 域名 + 7 URL 规则）
│  └─ china.json              # 48 条：中文站点广告与统计（均为域名规则）
├─ icons/                     # 16 / 32 / 48 / 128 PNG 图标 + icon.svg 源文件
├─ scripts/
│  ├─ build-rules.mjs         # 由域名 / URL 清单生成 rules/*.json（顶层数组格式）
│  └─ generate-icons.mjs      # 用本机 Edge/Chrome 无头渲染图标 PNG
├─ tests/
│  ├─ custom-rules.test.mjs   # 规则解析与 DNR 生成单元测试
│  ├─ site.test.mjs           # 站点规范化、白名单匹配、设置与统计单元测试
│  ├─ project.test.mjs        # 清单、规则集、图标、隐藏清单、隐私静态检查
│  └─ e2e.mjs                 # 真实浏览器端到端测试（本地站点 + 未打包扩展）
├─ docs/screenshots/          # 界面预览图
├─ package.json               # 仅提供脚本入口，无第三方依赖
└─ README.md
```

静态规则文件必须是**顶层 JSON 数组**（DNR 静态规则集格式），不要改回 `{ "rules": [...] }`。修改 `scripts/build-rules.mjs` 中的清单后运行 `npm run build:rules` 重新生成。

---

## 测试与验证

环境要求：Node.js 22+（端到端测试用到内置 `WebSocket` / `fetch`）；运行端到端测试还需要本机安装 Edge 或 Chrome。项目没有第三方 npm 依赖，不需要 `npm install`。如果终端里 `node` 不在 PATH，可把下方命令中的 `npm test` 换成 `node --test tests/*.test.mjs`。

```bash
# 单元测试 + 项目静态校验（40 项）
npm test

# 真实浏览器端到端测试（不会修改你的浏览器配置，使用临时用户目录）
npm run test:e2e

# 维护脚本
npm run build:rules   # 重新生成 rules/*.json
npm run build:icons   # 重新渲染 icons/*.png（可设 EDGE_PATH / CHROME_PATH）
```

端到端测试（`tests/e2e.mjs`）会启动一个本地 HTTP 测试站点与无头 Edge/Chrome，加载本目录的未打包扩展，逐项验证：

- 静态规则拦截 4 个探测请求（通用广告、隐私追踪、中文广告各覆盖），并统计来源域名；
- 通用选择器隐藏首屏广告、`MutationObserver` 隐藏动态插入的广告位、不隐藏正常正文；
- 保存自定义规则 `/ads.js` 后，刷新页面时请求不再到达本地服务器，计数与来源正确；
- 元素拾取：真实鼠标移动 / 点击、生成 `#pick-target` 规则、移除元素、对克隆节点生效、`Esc` 取消；
- 弹窗：初始数据、深浅色截图、站点白名单开关、总开关开关、重新开启后的恢复与持久化、拾取按钮；
- 主域名白名单 `localhost` 对子域名页面 `sub.localhost` 的放行，以及弹窗重新开启时正确移除覆盖它的白名单项；
- 设置页：规则数量、分类开关、白名单增删与非法输入、自定义规则错误 / 保存 / 还原、两步清空统计、窄屏无横向溢出；
- 屏蔽所有图片与视频：设置页开关、动态规则（ID `20000` 的 `image` + `media` 拦截、ID `20001` 的视频扩展名正则）、已加载图片即时隐藏、普通与 Shadow DOM 中图片 / 视频的隐藏、刷新后图片请求与经 fetch 拉取的 `.mp4`（含大写扩展名）被网络层拦截，以及关闭后规则移除、Shadow DOM 样式撤销、图片与视频恢复加载；
- 运行期间无未捕获异常或 error 级控制台日志。

本次交付已在本机 **Microsoft Edge 159.0.4402.78**（Windows 11，无头模式）上完整跑通全部 40 项单元 / 项目测试与上述端到端流程；端到端测试生成的截图位于 `tests/.artifacts/`（已加入 `.gitignore`，运行后自动生成）。`docs/screenshots/` 中保留了预览图。

---

## 隐私说明

- 扩展清单只声明：`declarativeNetRequest`、`declarativeNetRequestFeedback`、`storage`、`activeTab`、`contextMenus`，以及 `http://*/*`、`https://*/*` 的主机权限（内容脚本与规则需要）。
- 运行时代码不包含任何 `http(s)://` 远程地址，不使用 `eval` / `new Function` / `XMLHttpRequest` / `WebSocket`；唯一的 `fetch` 是设置页读取扩展包内的 `rules/*.json` 来显示规则数量。
- 页面统计只向后台发送「隐藏元素数量」，不上报页面内容或完整 URL；网络统计只解析被拦截请求的域名。
- 所有数据可通过扩展管理页的「移除」或设置页的「清空统计」清除。

---

## 已知限制

- **视频贴片 / 同源内嵌广告**：与正片同源传输的贴片视频广告（如部分视频站、流媒体）以及服务器端直接渲染的原生广告无法靠域名拦截或 CSS 隐藏彻底去除；本扩展不绕过付费墙、反广告检测或 DRM。
- **不做订阅自动更新**：规则是本地静态清单，不会联网拉取 EasyList 等订阅；可通过自定义规则补充。
- **选择器会随网站改版失效**：站点专用选择器与拾取规则都可能因页面结构调整而失效，可在设置页删除旧规则后重新拾取。
- **网络计数依赖未打包运行**：`onRuleMatchedDebug` 仅在「加载已解压的扩展」时可用。若日后打包分发，网络拦截、页面隐藏、白名单、自定义规则仍正常工作，但网络拦截计数可能为 0（隐藏元素数量由内容脚本上报，不受影响）。
- **不拦截主文档导航**：直接访问广告域名页面不会被拦截，这样避免误点链接后出现空白页。
- **白名单粒度**：以域名（忽略 `www.`）或 `localhost` 为单位，加入主域名会同时放行子域名；不支持纯 IP 地址页面。
- **自定义规则语法是有意精简的子集**：不支持 `$` 修饰符、正则与 `##` 语法；不支持元素拾取 iframe 内元素（请在该 iframe 内使用右键菜单）。
- **仅支持 Chromium 系浏览器**：依赖 Manifest V3 的 `declarativeNetRequest` 动态规则与静态规则集，不支持 Firefox / Safari。

---

## 维护指南

- **增删静态广告域名**：编辑 `scripts/build-rules.mjs` 中对应的 `domains` / `filters`，运行 `npm run build:rules`，再运行 `npm test` 校验数量与格式（`tests/project.test.mjs` 中的总数 `188` 与域名数 `180`，以及 `tests/e2e.mjs` 中设置页的三个分类数量断言需同步更新）。
- **增删站点隐藏选择器**：编辑 `content/cosmetic-data.js`；站点键支持 `a.com|b.com` 合并写法，匹配站点自身及子域名。无效选择器会在注入时被自动跳过，不会影响其他规则。
- **调整统计口径 / ID 分区**：修改 `lib/constants.js` 的 `RULE_ID` 与 `MAX_*` 常量，并同步 `background.js` 与测试。
- **重新生成本地预览图**：运行 `npm run test:e2e`，从 `tests/.artifacts/` 复制到 `docs/screenshots/`。

---

## 许可证与法律声明

本项目由 Dejiang2003 创作并享有全部著作权（© 2026-2027 Dejiang2003，保留所有权利），采用**严格的非商业许可**，并附有单独的法律声明：

- **禁止商用**：未经版权人事先书面授权，不得将本项目（含源代码、规则集、图标、文档、截图及衍生作品）的全部或任何部分用于任何商业用途，包括出售、出租、付费分发、捆绑或嵌入商业产品/服务、广告变现、在企业经营活动中使用等。
- **禁止访问未授权项目**：未经版权人事先书面授权，任何未授权项目（任何未获书面授权的个人、组织、产品、服务、平台或项目）不得以任何方式访问、使用、复制、修改、合并、发布或分发本项目；使用者也不得将本项目用于访问、抓取、绕过、干扰或攻击任何未经合法授权的网站、系统、账号、数据或其他项目。
- **唯一允许的用途**：仅限个人、非公开、非商业的本地学习、研究与技术评估，且须完整保留所有版权、许可与法律声明。任何超出该范围的用途均须事先取得版权人的书面授权。
- **免责声明**：本项目按“现状”提供，不附带任何明示或默示担保；因使用本项目产生的一切风险与责任由使用者自行承担。

完整条款以 [LICENSE](LICENSE) 为准，并请同时阅读 [LEGAL.md](LEGAL.md)（法律声明）。如需授权，请联系版权人：GitHub [@Dejiang2003](https://github.com/Dejiang2003) 或邮箱 zhangdejiang2021@163.com。
