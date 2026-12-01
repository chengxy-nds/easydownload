# Super 下载

小红书 + 抖音 + 快手笔记 + 哔哩哔哩视频 + 微博帖子解析工具。粘贴链接或 App 分享文案，解析标题、作者、文案、图片、视频，一键下载到本地。

## 功能

- **解析**：小红书读页面 `__INITIAL_STATE__` 的 `noteDetailMap`，取 `imageList` 原图与 `video.media.stream` 视频地址；抖音跟随短链拿到 `aweme_id`，读视频页 / 详情接口的 `play_addr`，`playwm` 转 `play` 得到无水印原地址；快手跟随短链到移动分享页 `m.gifshow.com/fw/photo/<id>`，读内嵌 JSON 的 `mainMvUrls`（无水印 mp4）、`caption`（文案）、`userName`（作者）、`coverUrls`（封面）、`audioUrls`（背景音乐 m4a）；哔哩哔哩用 BV 号调 `api.bilibili.com/x/web-interface/view` 取标题、UP 主、简介、封面、分 P（cid），被拦时改读视频页 `__INITIAL_STATE__.videoData` 兜底，再用 `x/player/playurl?platform=html5&high_quality=1` 取单文件 MP4（音画已合一），分 P 列表可切换（默认第 1 个）；微博先跑访客会话 `POST visitor.passport.weibo.cn/visitor/genvisitor2` 取 `SUB`/`SUBP`，再调 `m.weibo.cn/statuses/show?id=<mid>`（`weibo.com/<uid>/<bid>` 的 bid 是 base62 短码，按规则转 mid；`t.cn` / `mapp` 短链先跟随跳转归一），取 `raw_text`（无则 `text` 去标签）、作者、九宫格 `pics[].large.url`（`pic_num>9` 重调取全量）、长文补调 `statuses/extend`、视频按 `mp4_720p_mp4 → stream_url_hd → mp4_hd_mp4 → stream_url → mp4_ld_mp4` 取 ≤720p、转发帖递归；有视频时再跑 `weibo.com` 访客流程 + `ajax/statuses/show` 的 `playback_list`（`video/mp4`，按宽高码率倒序第一条）取高清，只在更清晰时替换；遇 418 退避重试，访客过期重跑 `genvisitor2`，不用写死 Cookie。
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
