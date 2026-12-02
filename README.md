# Super 下载

小红书 + 抖音 + 快手笔记 + 哔哩哔哩视频 + 微博帖子解析工具。粘贴链接或 App 分享文案，解析标题、作者、文案、图片、视频，一键下载到本地。

## 仓库结构（轻合并，2026-12-02）

一个仓库，两端共用一份解析核心：

```
super-download/
├── core/parse-core.js             解析核心（唯一事实来源）：小红书 / 抖音 / 快手 / B 站 / 微博解析、
│                                  ttwid 注册、buvid3 注册、高清原图探测、报错文案
├── api/parse.js                   网页端入口（薄适配层：fetch → core，Vercel Serverless Function）
├── api/core/parse-core.js         core 的副本（Vercel 只部署根目录内容，由同步脚本生成，不要直接改）
├── api/file.js、api/zip.js         下载代理 / 打包 ZIP
├── public/                        网页前端（App 式两页：解析 / 结果 / 历史）
├── miniprogram/                   小程序端（整个小程序，见 miniprogram/README.md）
│   ├── utils/parse.js             小程序入口（薄适配层：wx.request → core）
│   └── utils/core/parse-core.js   core 的副本（小程序只打包导入的文件夹，由同步脚本生成，不要直接改）
├── scripts/sync-core.js           同步脚本
└── vercel.json、package.json       网页部署配置
```

改解析逻辑只改 `core/parse-core.js`，然后跑同步再推：

```bash
node scripts/sync-core.js           # 同步到 api/core/ 和 miniprogram/utils/core/
node scripts/sync-core.js --check   # 只检查是否同步
node miniprogram/test/test-parse.js  # 小程序单测（277 项）
```

- **Vercel 不用改任何设置**：网页文件都在根目录原位置（`api/`、`public/`、`vercel.json`），推上去后在 Dashboard 点重新部署即可，线上站不会断。
- **小程序导入**：微信开发者工具里导入 `super-download/miniprogram` 这个文件夹（不要再导入旧的 `super-download-miniprogram`）。
- 仓库只放文本文件（推送工具推不了二进制文件）。

## 功能

- **解析**：小红书读页面 `__INITIAL_STATE__` 的 `noteDetailMap`，取 `imageList` 原图与 `video.media.stream` 视频地址；抖音先注册 `ttwid`（见下），跟随短链拿到 `aweme_id` 和类型（note/video），再抓干净分享页 `https://www.iesdouyin.com/share/note/<id>/` 或 `/share/video/<id>/`（移动 UA + `Cookie: ttwid=<值>`），读 `_ROUTER_DATA` 里 `videoInfoRes.item_list` 的作者、文案、图片 `url_list` 与视频 `play_addr`，`playwm` 转 `play` 得到无水印原地址；取不到数据时重注册一个 ttwid 再试一次，仍失败才走视频页内嵌数据 / 详情接口兜底；快手跟随短链到移动分享页 `m.gifshow.com/fw/photo/<id>`，读内嵌 JSON 的 `mainMvUrls`（无水印 mp4）、`caption`（文案）、`userName`（作者）、`coverUrls`（封面）、`audioUrls`（背景音乐 m4a）；哔哩哔哩用 BV 号调 `api.bilibili.com/x/web-interface/view` 取标题、UP 主、简介、封面、分 P（cid），被拦时改读视频页 `__INITIAL_STATE__.videoData` 兜底，再用 `x/player/playurl?platform=html5&high_quality=1` 取单文件 MP4（音画已合一），分 P 列表可切换（默认第 1 个）；微博先跑访客会话 `POST visitor.passport.weibo.cn/visitor/genvisitor2` 取 `SUB`/`SUBP`，再调 `m.weibo.cn/statuses/show?id=<mid>`（`weibo.com/<uid>/<bid>` 的 bid 是 base62 短码，按规则转 mid；`t.cn` / `mapp` 短链先跟随跳转归一），取 `raw_text`（无则 `text` 去标签）、作者、九宫格 `pics[].large.url`（`pic_num>9` 重调取全量）、长文补调 `statuses/extend`、视频按 `mp4_720p_mp4 → stream_url_hd → mp4_hd_mp4 → stream_url → mp4_ld_mp4` 取 ≤720p、转发帖递归；有视频时再跑 `weibo.com` 访客流程 + `ajax/statuses/show` 的 `playback_list`（`video/mp4`，按宽高码率倒序第一条）取高清，只在更清晰时替换；遇 418 退避重试，访客过期重跑 `genvisitor2`，不用写死 Cookie。
- **高清原图**：每张图用原始 key 去 `ci.xiaohongshu.com` / `sns-img-bd.xhscdn.com` / `sns-img-al.xhscdn.com` 探测原图，候选地址必须真实存在、是图片、像素与声明尺寸完全一致才算原图，否则标为「预览图（1080）」。
- **都能下载**：封面、文案（复制 / .txt）、图片、视频、音频（抖音独立 BGM 地址；快手 `audioUrls` 的 m4a；小红书视频音频在视频文件里；B 站音频已包含在单文件 MP4 里，无需单独下载；微博没有单独的音频取法，音频在视频文件里）、Live 视频。快手图集无官方字段名，通用抓取不到时明确提示「该作品图片暂不支持」，不编字段名。
- **下载方式**：保存走 `/api/file` 真实下载链接（`Content-Disposition: attachment`），直接下载到本地，**不用 `navigator.share`，不弹分享面板**。每次保存都有明确提示：成功写文件名和大小，失败写原因。B 站直链带签名、有效期短（约 25 分钟后可能失效），请解析后尽快下载；历史记录打开 B 站结果时会重新解析，不用缓存的直链。
- **全部下载**：弹 toast 显示「正在下载第 X 张 / 共 N 张」，逐个顺序下载，下完关闭 toast；打包 ZIP 另外保留（服务端打包）。
- **界面简洁**：只留输入框 + 解析、标题文案、图片网格、下载；历史默认收起。

## 本地运行

```bash
npx vercel dev
```

零依赖，纯 Node Serverless Functions（`api/`）+ 静态前端（`public/`），可直接部署到 Vercel。

## 注意

小红书 / 抖音 / 快手会对机房 IP 返回 404 / 空壳页 / 反爬页，解析失败时会如实返回原因，不编造内容；在真实网络（手机 / 家用宽带）上解析成功率更高。快手移动 UA 访问 PC 页会直接返回反爬 JSON，所以只请求移动分享页，不把 `/fw/photo/<id>` 重写成 `/short-video/<id>`。

B 站补充（2026-12-01 沙箱实测）：`view` 接口在机房 IP 上 3/3 返回 `-412 request was banned`，视频页 4/4 返回 200 且 `videoData` 完整——所以元信息是 view 优先、页面兜底，两条路互补；取流 `playurl` 不受影响，`qn=80` 请求下两条视频实际返回 720P、一条返回 1080P，匿名清晰度按视频而定、结果里如实写实际值，不写死上限；1080P+ / 大会员内容匿名拿不到，取流失败时明确报错；DASH 分轨不合并（Vercel 运行时没有 ffmpeg），只在取流返回 dash 时如实标记；B 站图文 / 专栏不在视频解析路径内。`b23.tv` 短链只在单测里用合成数据覆盖过跳转识别，没有真实短链可验，需要用户贴一条真实短链验证。

微博补充（2026-12-01 沙箱实测，真帖 `m.weibo.cn/status/5155768539808352`，作者神奇海螺，文案“一股无名火，上吊都没力了🤡”，2 张图）：`genvisitor2` 返回 `retcode 20000000` 带 `SUB`/`SUBP`，无 Cookie 时 `show` 302 到访客鉴权页（预期行为），带 Cookie 后 `show` 200 且 `ok:1`，图文解析成功；`bid PnoNfF9Be ↔ mid 5155768539808352` 双向换算一致。`pics[].large.url` 的尺寸段是 `mw2000`，但与同 pid 的 `/large/` 地址字节完全一致（两张图 MD5 相同），即原图本身不超过 2000px 时 `large.url` 就是原图；超过 2000px 的图是否仍一致未验证。注意：第一次探测时两条链接都曾返回一次 `weibo_visitor`（各约 22 秒），紧接着重跑即通过（2.5 秒 / 0.7 秒），原因未定位到具体一次请求，疑似当时访客会话或网络的一次性抖动；真机上如果偶发此错，重试一次即可。视频帖、高清 `ajax` 路线、`t.cn` / `mapp` 跳转、转发帖 / `>9` 图 / 长文边界都没有真实微博链接可验，只在单测里用合成数据覆盖过，需要用户贴真实链接验证。

抖音补充（2026-12-01 沙箱实测）：`ttwid` 机制——注册 `POST https://ttwid.bytedance.com/ttwid/union/register/`（`Content-Type: application/json`，body `{"region":"cn","aid":1768,"needFid":false,"service":"www.douyin.com","migrate_info":{"ticket":"","source":"node"},"cbUrlProtocol":"https","union":true}`），成功返回 `{"status_code":0,"message":"union register success",...}`，`Set-Cookie` 里的 `ttwid` 取出来 URL-decode 再用，格式 `1|<30位随机>|<unix时间戳>|<sha256>`，Max-Age 约 1 年；注册一次即可，不需要 key，token 只放内存缓存（模块级变量），不写文件、不持久化、不进仓库。关键行为：裸抓短链只返回 200、75KB，`_ROUTER_DATA` 在但 `videoInfoRes` 出现 0 次；带 ttwid Cookie 抓干净分享页 `https://www.iesdouyin.com/share/note/<id>/` 返回 200、约 133KB，`videoInfoRes` 在，作者、文案、图片 `url_list` 全在；短链跳转落地的带跟踪参数地址即使带 Cookie 也拿不到数据，所以流程必须是先解析短链拿 `aweme_id` 和类型，再抓干净地址。另外桌面 UA 会直接返回约 72KB 的 JSVM 反爬壳，必须用移动 UA。失败重试：分享页没取到数据时重新注册一个 ttwid 再试一次；注册本身失败时如实走老报错，不编内容。详情接口（`aweme/v1/web/aweme/detail`）要 `a_bogus` 签名，不实现，只保留作最后兜底。实测：图文 `https://v.douyin.com/P8U6fPHgRn8/`（呆呆颠，aweme_id 7712788265308584522）返回成功，noteType=image、1 张图、作者呆呆颠；视频 `https://v.douyin.com/HuT9132ZQGI/`（厨师视频，aweme_id 7712476279149537481）返回成功，noteType=video、作者陈天睡大觉、无水印播放地址正常。
