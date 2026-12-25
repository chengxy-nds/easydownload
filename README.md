# EasyDownload

面向 **9 大内容平台** 的无水印原图、高清视频、实况动图与文案解析下载工具。支持粘贴分享文案（自动提取链接并匹配平台），提供 **Web 网页端**（纯静态双栏响应 + Vercel Serverless Functions）与 **微信小程序端**（端上直连优先 + 云端兜底），零运行时依赖。

## 支持平台与能力矩阵

| 平台 | 识别域名 | 支持内容 | 核心数据源 |
| --- | --- | --- | --- |
| **小红书** | `xiaohongshu.com`、`rednote.com`、`xhslink.cn`、`xhslink.com` | 图文（含高清原图探测）、Live 实况视频、视频 | `__INITIAL_STATE__` / H5 SSR `noteData` / Feed 接口兜底 |
| **抖音** | `douyin.com`、`iesdouyin.com` | 无水印视频、图文图集、单图动图、独立 BGM 音频 | `_ROUTER_DATA` / `RENDER_DATA` + `ttwid` 干净分享页 |
| **快手** | `kuaishou.com`、`chenzhongtech.com`、`gifshow.com` | 无水印视频、封面、独立 BGM 音频、部分图集 | 移动分享页内嵌 JSON (`m.gifshow.com/fw/photo/<id>`) |
| **哔哩哔哩** | `bilibili.com`、`b23.tv` | 分 P 视频（单文件 progressive MP4）、封面、音频轨 | `buvid3` 访客 `view` 接口 + 页面 `videoData` + `playurl` |
| **微博** | `weibo.com`、`weibo.cn`、`t.cn` | 九宫格/多图（>9 图）、长文、转发帖、高清视频 | `genvisitor2` 访客会话 + `statuses/show` + PC `playback_list` |
| **X (Twitter)** | `x.com`、`twitter.com`、`t.co` | 原图（`:orig`）、最高码率 MP4 视频、GIF、多图 | SSR RSC HTML → `syndication` 接口 → `fxtwitter` 兜底 |
| **Instagram** | `instagram.com`、`instagr.am` | 公开帖子单图、Reels/TV 视频、图文混合轮播 | `/embed/captioned/` → Web GraphQL → OpenGraph |
| **Reddit** | `reddit.com`、`redd.it` | 多图相册、单图、`v.redd.it` 视频 + 独立音轨探测 | `www.reddit.com` / `old.reddit.com` `.json` + 音频探测 |
| **TikTok** | `tiktok.com` | 无水印视频、多图图集、背景音乐音频 | `__UNIVERSAL_DATA_FOR_REHYDRATION__` / `SIGI_STATE` |
| **微信视频号** | `channels.weixin.qq.com`、`finder.video.qq.com` | 显式不支持（返回 `channels_unsupported`） | 无公开外链且媒体流客户端加密，主动拒绝并提示原因 |

---

## 仓库结构与系统架构

整个仓库通过依赖注入实现 **一套解析核心驱动双端**：

```text
super-download/
├── core/parse-core.js              # 解析核心（唯一事实来源）：9 大平台解析、凭证缓存、原图探测
├── api/
│   ├── parse.js                    # Web 端解析入口（fetch 适配层 + Vercel Serverless Function）
│   ├── file.js                     # 流式代理下载/内嵌预览（支持 Range 206 透传与中文下载名）
│   ├── zip.js                      # 服务端打包 ZIP 兜底
│   ├── _cdn.js                     # 九大平台 CDN 域名白名单、Referer 映射、安全跳转校验（防 SSRF）
│   └── core/parse-core.js          # core 副本（npm run sync 生成，勿直接修改）
├── public/                         # Web 端静态界面（桌面端左栏解析+结果 / 右栏历史；移动端三页切换）
│   ├── index.html
│   ├── styles.css
│   └── app.js                      # 含浏览器端纯 JS 无压缩 ZIP 构建与触屏系统分享存相册
├── miniprogram/                    # 微信小程序端（详见 miniprogram/README.md）
│   ├── utils/parse.js              # 小程序适配层：wx.request 直连优先 + Vercel 接口兜底
│   ├── utils/core/parse-core.js    # core 副本（npm run sync 生成，勿直接修改）
│   └── test/test-parse.js          # 小程序解析与端到端单测
├── scripts/
│   ├── sync-core.js                # 同步 core/ 到两处运行副本并校验字节一致
│   └── stamp-assets.js             # 构建期给 styles.css / app.js 注入内容 SHA-256 指纹 (?v=hash)
├── test/test-api.js                # API、CDN 安全边界与全平台解析单测
├── vercel.json                     # 构建命令、Serverless 超时与 HTML/静态资源防缓存头策略
└── package.json
```

### 公共底层机制

1. **依赖注入与跨端复用（`createParseCore({ request, storage, platform })`）**
   - 核心层不直接调用 `fetch`、`wx.request`、`Buffer` 或 `localStorage`，所有网络请求与凭证存储均由宿主注入，图片宽高检测（JPEG SOF / PNG IHDR / WebP VP8 / VP8L / VP8X）与正则/JSON 平衡括号抽取均为纯 JS / `Uint8Array` 手写实现。
   - **入口链接提取**：`extractUrls` 从整段分享文案抽出所有 URL，`detectPlatform` 按主机名精确匹配九大平台后缀，自动跳过广告/追踪域名并命中目标平台。

2. **安全代理转发与下载（`api/_cdn.js` + `api/file.js`）**
   - 浏览器和部分小程序无法直接跨域下载带防盗链的视频/图片，统一下载走 `/api/file`：
     - **白名单与防 SSRF**：强制只允许 `https:` 且域名后缀在 `PLATFORM_CDN` 列表内；`safeFetch` 采用 `redirect: 'manual'` 手动追踪最多 5 次重定向，**每一跳都重新校验域名白名单**，防止开放重定向漏洞。
     - **防盗链伪装**：按目标 `hostname` 精准注入各平台对应 `Referer` 与移动端 UA。
     - **媒体流透传与命名**：`mode=inline` 透传 `Range` 头返回 `206 Partial Content` 供页内播放器拖动；`mode=download` 生成兼顾 ASCII 回退与 RFC 5987 UTF-8 编码的 `Content-Disposition`。
   - **Web 端批量打包**：桌面端直接由前端 `buildZipBlob`（纯 JS CRC-32 + 存储模式 ZIP）在浏览器内拼装下载；触屏设备支持通过 Web Share API（`navigator.share`）直接唤起系统分享面板存储视频/图片到手机相册。
   - **小程序代理**：手机端直连被限流或遇到国内不可直连域（X / Instagram / Reddit / TikTok 及小红书防盗链 `sns-img-al.xhscdn.com` 节点）时，自动走独立站 `/api/parse` 与 `/api/file` 兜底。

3. **部署防缓存机制（Cloudflare + Vercel）**
   - `scripts/stamp-assets.js` 在 Vercel 构建期自动计算 `public/styles.css` 与 `public/app.js` 的 8 位 SHA-256 指纹并写入 `public/index.html`（`?v=<hash>`），源码仓库保持无污染。
   - `vercel.json` 对 `/` 与 `/index.html` 下发 `Cache-Control: public, max-age=0, must-revalidate`、`CDN-Cache-Control: no-store` 与 `Cloudflare-CDN-Cache-Control: no-store`，阻止 CDN/浏览器缓存旧入口；对带 `?v=` 的版本化静态资源下发 1 年 `immutable` 缓存，兼顾秒更新与二次加载速度。

---

## 各平台解析原理详解

### 1. 小红书 (`xiaohongshu`)
- **链接识别与设备绑定**：支持长链与 `xhslink.cn` / `xhslink.com` 短链。每次解析生成同一套 `webId` 设备标识 Cookie 请求页面并跟随短链跳转，同时保留落地页 URL 中的 `xsec_token` / `xsec_source` 访问令牌。
- **三层状态提取**：
  1. 清理 HTML 中 `__INITIAL_STATE__` / `__INITIAL_SSR_STATE__` 内的裸 JS `undefined` 后做平衡 JSON 抽取，依次兼容桌面端 `state.note.noteDetailMap[noteId].note`、移动端 H5 SSR `state.noteData.data.noteData` 与 `normalNotePreloadData`，并校验笔记非空（识别机房 IP 下“HTTP 200 但仅返回空壳”的假成功页）。
  2. 若空壳或未取到笔记且有 `noteId`，携带 `xsec_token` 轮询 4 组备选路径（`xiaohongshu.com` 与 `rednote.com` 下的 `/explore/`、`/discovery/item/`，每次间隔 600ms）。
  3. 仍未取到时，调用 `POST https://edith.xiaohongshu.com/api/sns/web/v1/feed` 数据接口兜底（机房 IP 常返回 406 风控）。
- **媒体与高清原图探测**：
  - 全量媒体与头像链接统一将 `http://` 升级为 `https://`；视频按 `h264 → h265 → h266 → av1` 或 `consumer.originVideoKey` 拼接无水印直链；每张图片同时扫描 `stream` 与文本中的 `sns-video*.mp4` 提取 Live 实况视频。
  - 针对小红书网页默认下发水印/压缩预览图的问题，抽取 URL 中的原始文件 `key`，以 3 路并发（18s 总预算、每次截断抓取前 192KB）试探 `ci.xiaohongshu.com`、`sns-img-bd.xhscdn.com`、`sns-img-al.xhscdn.com` 的根目录与 `/notes_pre_post/` 路径，手写解析图片二进制头部尺寸，**仅当真实像素宽高与声明尺寸完全一致时**才采信为「原图」，否则诚实标记为「预览（1080）」。

### 2. 抖音 (`douyin`)
- **防空壳与 `ttwid` 会话机制**：
  - 抖音桌面 UA 会触发约 72KB 的 JSVM 反爬壳，短链落地页带跟踪参数时也常缺少作品字段，因此解析全程采用移动 UA。
  - 首跳跟随短链提取 `aweme_id` 与作品类型（`note` / `video`），先尝试从返回页提取 `_ROUTER_DATA`（含 `videoInfoRes.item_list`）、`RENDER_DATA` 或 `__INIT_PROPS__`。
  - 若首跳为空壳页，则向 `https://ttwid.bytedance.com/ttwid/union/register/` POST 注册游客 `ttwid` Cookie（有效期约 1 年，支持模块内存与小程序 Storage 复用），携 `ttwid` 请求去参数干净分享页 `https://www.iesdouyin.com/share/note/<id>/` 或 `/share/video/<id>/`；失败时强制重注册一次 `ttwid` 重试。
  - 最后尝试官方详情接口 `/aweme/v1/web/aweme/detail/` 兜底（不实现 `a_bogus` 签名），失败时按首跳、分享页、详情接口精确返回分步错误码（如 `douyin_shortlink_403`、`douyin_detail_403`）。
- **无水印与动图提取**：
  - 视频将 `video.play_addr.url_list` 中的 `/playwm/` 替换为 `/play/` 直接获得无水印 MP4。
  - 图文帖提取 `detail.images`（避免把图集自带的幻灯片视频当主视频），并把每张图附带的 `images[i].video.play_addr` 同样去水印提取为单图动图 `liveVideoUrl`；同时提取 `music.play_url.url_list` 作为独立音频。

### 3. 快手 (`kuaishou`)
- **移动端分享页通道**：
  - 请求输入链接跟随 `v.kuaishou.com` 等短链跳转到移动分享页并尝试提取；若未直接拿到媒体，提取作品 ID 后直接请求标准移动分享页 `https://m.gifshow.com/fw/photo/<id>`。
  - **关键反爬边界**：移动 UA 访问 PC 页 `/short-video/<id>` 会直接被返回约 63 字节的反爬 JSON，因此代码严禁把 `/fw/photo/<id>` 改写成 PC 路径。
- **字段与兜底策略**：先检测反爬验证页并解除嵌入式 HTML 文本转义，优先读取 `mainMvUrls[0].url`（无水印 MP4）、`caption`（文案）、`userName`/`artist`（作者）、`avatarUrls`、`coverUrls[0].url`（封面）与 `audioUrls[0].url`（M4A 背景音乐）。快手图集无固定公开字段，非视频作品尝试通用图集匹配并提示可能缺图，仅有文案无媒体时如实返回 `images_unsupported`。

### 4. 哔哩哔哩 (`bilibili`)
- **链接规范化与 `buvid3` 凭证**：
  - 从长链或 `b23.tv` 短链重定向后的 `finalUrl`/HTML 中提取 `BV` 号与 `?p=` 分 P 索引；若仅含 `av` 号则返回 `bad_link` 提示复制 BV 链接（小程序直连 `wx.request` 无法读取跳转后最终 URL 时由云端 `fetch` 兜底识别）。
  - 向 `https://api.bilibili.com/x/frontend/finger/spi` 免费申请游客 `buvid3` Cookie 并缓存约 180 天，解决机房 IP 调 `view` 接口报 `-412` 拦截的问题。
- **双路元信息与 Progressive 取流**：
  - 元信息优先调用 `https://api.bilibili.com/x/web-interface/view?bvid=<BV>`（遇 `-400` 重试，遇 `-412`/空数据重注册 `buvid3` 重试），失败时自动降级从视频页 `https://www.bilibili.com/video/<BV>` 提取 `__INITIAL_STATE__.videoData`（并复用短链阶段预取的 HTML 避免重复请求）。
  - 取流按 `qn=80 → qn=64` 请求 `https://api.bilibili.com/x/player/playurl?bvid=<BV>&cid=<CID>&qn=<qn>&platform=html5&high_quality=1`，获取单文件音画合一的 progressive MP4（`data.durl`）。运行时不含 `ffmpeg`，当接口仅返回 DASH 分轨（`data.dash`）时如实标记 `dashAvailable` 并提取最大带宽音频轨，不做客户端合流。直链含临时签名（约 25 分钟失效），打开历史记录时会自动重解析刷新直链。

### 5. 微博 (`weibo`)
- **双通道 ID 转换与访客会话**：
  - `weiboBidToMid` 实现微博 base62 短链码 `bid` 到数字 `mid` 的精确换算；`t.cn`、`mapp.api.weibo.cn` 短链先跟随重定向还原帖子 ID；`video.weibo.com/show?fid=` 播放页链接支持提取内嵌帖子 ID 或直链 MP4。
  - 每次会话先向 `POST https://visitor.passport.weibo.cn/visitor/genvisitor2` 申请移动端访客 `SUB`/`SUBP`（30 分钟缓存），遇 `302` 鉴权跳转或 `418` 反爬状态码自动强刷凭证并按 `600ms / 1500ms / 3000ms` 退避重试，无需硬编码人工 Cookie。
- **正文扩展与高清二次升级**：
  - 调 `https://m.weibo.cn/statuses/show?id=<mid>` 获取基础内容（优先取 `raw_text`）；当 `pic_num > 9` 时自动重调补齐多图；当 `isLongText` 为真时补调 `statuses/extend` 取完整长文；转发帖递归拼接原博内容与图/视频。
  - 主路线按 `mp4_720p_mp4 → stream_url_hd → mp4_hd_mp4 → stream_url → mp4_ld_mp4` 取 ≤720P 视频；有视频时再额外走 PC 端 `passport.weibo.com/visitor/genvisitor` + `incarnate` 访客流程调用 `https://weibo.com/ajax/statuses/show?id=<mid>`，解析 `playback_list` 中分辨率更高的 MP4 进行替换（高清失败不阻断主视频）。

### 6. X / Twitter (`x`)
- **短链解析与三层降级链路**：
  - 识别 `x.com` / `twitter.com` 的 `/status/<id>`，若输入 `t.co` 短链则跟随跳转还原真实推文 ID。
  - **主通道（SSR RSC 页）**：直接请求 `https://x.com/i/status/<id>`，从服务端直出文本中解码 `display_text_range` 与 `full_text`（按 Unicode 码点数组 `Array.from` 切片以完整保留 Emoji），按 `rest_id` 精确匹配主推文作者及 `media_entities2` / `media`。
  - **兜底 A（嵌入接口）**：按推文 ID 计算 `twitterSyndicationToken`，请求 `https://cdn.syndication.twimg.com/tweet-result`（支持引用推文 `quoted_tweet`）。
  - **兜底 B（公共 API）**：请求 `https://api.fxtwitter.com/status/<id>`。
- **原图与高码率选取**：图片统一将 `pbs.twimg.com/media/` 升级为 `:orig` / `?name=orig` 原图；视频从 `video_info.variants` 过滤 `video/mp4` 并按 `bitrate` 降序选出最高码率直链（多视频时首条作为主视频，其余视频与封面并入图片/Live 列表），同时清理正文末尾自动拼接的 `t.co` 短链。

### 7. Instagram (`instagram`)
- **公开帖与 Reels 三层链路**：支持 `/p/`、`/reel/`、`/reels/`、`/tv/` 格式：
  1. **官方公开嵌入页**：请求 `/<kind>/<shortcode>/embed/captioned/`，提取内嵌 `gql_data.shortcode_media` / `shortcode_media` JSON 节点或 `EmbeddedMediaImage` / `<video>` 标签；
  2. **Web GraphQL 查询**：携带公开 `X-IG-App-ID` (`936619743392459`) 与 `X-FB-LSD` 向 `/graphql/query` 提交 `doc_id=8845758582119845` 查询；
  3. **OpenGraph 兜底与登录墙识别**：提取规范页 `og:video` / `og:image`，若检测到跳转 `/accounts/login` 或 `LoginForm` 则明确返回 `ig_login_required`。
- **混合轮播处理**：解析 `edge_sidecar_to_children.edges`，同时支持纯图、Reels 单视频以及同一帖子内的图片 + 视频混合滑块（视频滑块同时提供封面大图与 `liveVideoUrl` 视频下载）。

### 8. Reddit (`reddit`)
- **帖子归并与镜像降级**：支持 `/comments/<id>`、`redd.it/<id>` 及 `/r/<sub>/s/<share>` 分享短链（先请求重定向取真实帖子 ID）。依次请求官方开放 JSON 接口 `https://www.reddit.com/comments/<id>.json?raw_json=1` 与 `https://old.reddit.com/comments/<id>.json?raw_json=1`（绕过主站机房 IP 偶发 403 限流），支持 `crosspost_parent_list` 交叉发帖读取并对所有文本和 URL 还原 HTML 实体。
- **多图与音画分离处理**：覆盖多图相册（`is_gallery` + `gallery_data.items` + `media_metadata`）、单图及 `v.redd.it` 原生视频（`reddit_video.fallback_url`）。针对 Reddit 视频无内嵌音轨的特性，自动并发探测同目录下的 `CMAF_AUDIO_128.mp4`、`DASH_AUDIO_128.mp4`、`DASH_audio.mp4` 音轨，探测成功则一并提供独立视频与 `audioUrl` 音频下载并给出音画分离提示。

### 9. TikTok (`tiktok`)
- **页面状态抽取**：跟随 `tiktok.com` 短链跳转后，依次解析 HTML 中 `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">` 内的 `__DEFAULT_SCOPE__['webapp.video-detail' | 'webapp.reflow.video.detail'].itemInfo.itemStruct` 与兼容版 `SIGI_STATE.ItemModule`；若落地页缺少数据但已识别 `itemId`，则再请求规范链接 `https://www.tiktok.com/@_/video/<id>` 兜底。
- **媒体提取**：支持无水印视频（`video.playAddr` / `downloadAddr`、封面 `originCover`、清晰度与时长）、多图轮播图集（`imagePost.images`）及独立 BGM 音频（`music.playUrl`）。

### 10. 微信视频号 (`channels` · 主动不支持)
- 识别到 `channels.weixin.qq.com` 或 `finder.video.qq.com` 域名时直接拦截并返回 `channels_unsupported`，诚实告知「视频号无公开外部链接且视频流为客户端加密，无法通过网页/小程序公开解析」，避免误判成无效链接或虚假解析。

---

## 本地开发、同步与测试

```bash
# 本地启动完整 Web + Serverless 环境
npx vercel dev

# 修改 core/parse-core.js 后必须同步副本到 api/core/ 与 miniprogram/utils/core/
npm run sync

# 检查两端 core 副本字节是否一致
npm run check

# 构建期验证：为 public/index.html 静态资源注入 SHA-256 版本号 (?v=hash)
npm run build

# 运行 API、CDN 白名单、SSRF 防护与海外/国内解析单测（50 项）
npm run test:api

# 运行小程序解析与复制文案单测（294 项）
npm run test:core

# 全量校验（同步检查 + API 测试 + 小程序测试）
npm test
```

- **小程序端部署**：在微信开发者工具直接导入 `miniprogram/` 目录，详见 [miniprogram/README.md](miniprogram/README.md)；微信小程序后台 `request` 与 `downloadFile` 合法域名白名单需配置线上域名 `https://easydownload.xiaofucode.com`。
- **Cloudflare 代理建议**：若在 Vercel 前开启 Cloudflare 橙色云朵代理，建议将 Cloudflare 控制台 **Caching → Configuration → Browser Cache TTL** 设为 `Respect Existing Headers`，发版后无需手动清缓存即可由 `?v=<hash>` + `Cloudflare-CDN-Cache-Control: no-store` 自动刷新。

---

## 已知边界与风控说明

- **机房 IP 风控**：小红书、抖音、快手及部分海外平台（Instagram、Reddit、TikTok）对云机房 IP 会返回空壳页、403/406 或触发登录墙/人机验证。解析核心已针对各平台做了真机直连优先、失败显式分步报错（不编造数据），在家用宽带或手机移动网络下成功率明显更高。
- **不合并客户端音视频**：B 站仅返回 DASH 分轨时、以及 Reddit 视频音画分离时，因 Serverless 与小程序均不携带 `ffmpeg`，统一如实提供独立视频与音频文件下载并给予清晰提示。
- **时效直链**：B 站 `playurl` 直链带临时签名（约 25 分钟过期），历史记录重新打开该条目时会自动重新解析刷新直链。
- **仅文本仓库约束**：本仓库仅存放文本源码与纯文本内联 SVG/CSS，不提交二进制图片资产。
- **提取字幕**：视频结果可提取字幕文案，走硅基流动 SenseVoiceSmall（免费，无时间戳），需在 Vercel 环境变量配置 `SILICONFLOW_API_KEY`；可选配 `GROQ_API_KEY` 作备用通道（Whisper，带分段时间戳）。未配置时接口返回 `transcribe_not_configured`。
- **微信视频号**：免费代理优先解析；可选配 Vercel 环境变量 `YUANBAO_COOKIE`（腾讯元宝网页版登录 cookie）作兜底，代理失效或视频加密时走元宝通道，加密视频经 `/api/channels-file` 做 ISAAC64 解密后下载。未配置时只走代理。
- **红果短剧/漫剧**：只用公开明文文件与公开评论接口。第 1 集公开文件是全长 360p，可直接下载；第 2 集起公开渠道只有试看（分享链接 30 秒、播放页 10 秒），界面明确标注试看，不冒充全集。评论可翻页拉取。
