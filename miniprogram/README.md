# EasyDownload · 微信小程序版

小红书 + 抖音 + 快手笔记 + 哔哩哔哩视频 + 微博帖子解析工具的小程序版。粘贴链接或 App 分享文案，解析标题、作者、文案、图片、视频，图片 / 视频一键存进手机相册。

为什么做小程序版：独立站（Vercel）解析跑在机房 IP 上，抖音 / 小红书经常只回空壳页；小程序的请求从用户手机自己的网络直接发出去，是手机 IP，被拦概率小很多。而且小程序有直接存相册的接口，图片、视频点一下就进相册，不用走浏览器下载那套。

## 目录结构

```
super-download/miniprogram/   （总仓库 super-download 里的一个子目录；开发者工具导入这个文件夹，
                           不要再导入旧的 super-download-miniprogram）
├── app.json                 小程序配置（自定义 tabBar：解析 / 历史；结果页 pages/result/result）
├── app.js                   全局数据（版本号、Vercel 兜底地址）
├── app.wxss                 全局样式（共用按钮、提示条）
├── custom-tab-bar/          自定义 tabBar（解析 / 历史；两个图标纯 CSS 画，无图片文件）
├── project.config.json      项目配置（appid 先用 touristappid 占位）
├── sitemap.json             不允许被微信搜索收录
├── pages/index/             首页：只有解析入口（index.wxml / index.wxss / index.js / index.json）
├── pages/result/            结果页：状态 + 大号数字 + 下载动作 + 视频/图片 + 文案沉底
├── pages/history/           历史页：tabBar 第二栏，白卡列表
├── utils/parse.js           解析入口（薄适配层：wx.request → core；解析逻辑不在这里）
├── utils/core/parse-core.js 解析核心副本（由仓库根目录 scripts/sync-core.js 从 core/ 同步生成，不要直接改）
├── utils/copytxt.js         文案存 .txt（拼内容、写本地文件、打开文档；按钮按手机规则隐藏，功能代码还在）
├── utils/store.js           当前解析结果共享 store（首页放、结果页读）
├── utils/toast.js           提示条混入（首页、结果页共用）
├── utils/history.js         解析历史本地存储 + 历史 tab 角标
├── test/test-parse.js       Node 单测（mock wx，跑合成数据用例）
└── README.md                本文件
```

解析核心在仓库根目录 `core/parse-core.js`（唯一事实来源，网页端和小程序端共用）。
改解析逻辑只改那里，然后从仓库根目录跑 `node scripts/sync-core.js` 同步到
`miniprogram/utils/core/`（和网页端 `api/core/`）再推；不要直接改 `utils/core/` 里的副本。

注意：仓库只放文本文件。tabBar 用的是自定义组件，两个图标（放大镜、时钟）都是纯 CSS 画的，不依赖图片文件——推送工具推不了二进制文件，图片类资源不要直接进仓库。

解析能力与独立站 v1.1.0 一致：小红书读 `__INITIAL_STATE__` 的 `noteDetailMap`；抖音先由短链拿到作品 id 和类型（图文还是视频），再带 `ttwid` Cookie 抓干净分享页 `https://www.iesdouyin.com/share/note/<id>/` 或 `/share/video/<id>/` 读 `_ROUTER_DATA` / `RENDER_DATA`（空数据时重注册一个 ttwid 再试一次；注册失败如实走老报错；详情接口要 `a_bogus` 签名，只作最后兜底，不实现签名），`play_addr` 里 `playwm` 转 `play` 得无水印原地址；抖音图文走 share/note 通道（读 `_ROUTER_DATA`，按 `aweme_id` 匹配）；抖音动图每张图的 `video.play_addr` 提取成无水印 mp4（界面标“动图”）；小红书 Live 照片每张同时解析 `liveVideoUrl`（界面标“Live”）；快手短链跟随跳转后读移动分享页 `m.gifshow.com/fw/photo/<id>` 的内嵌 JSON，`mainMvUrls` 是无水印 mp4，`caption` 是文案，`userName` 是作者，`coverUrls` 是封面，`audioUrls` 是背景音乐 m4a，图集无官方字段名、通用抓取不到时明确报“该作品图片暂不支持”，反爬短 JSON 明确报 blocked；哔哩哔哩用 BV 号调 `api.bilibili.com/x/web-interface/view` 取标题、UP 主、简介、封面、分 P（cid），被拦时改读视频页 `__INITIAL_STATE__.videoData` 兜底，再用 `x/player/playurl?platform=html5&high_quality=1` 取单文件 MP4（音画已合一），分 P 列表可切换（默认第 1 个），匿名清晰度按实际返回写（实测有 720P 也有 1080P），直链有效期短、现解析现下载，DASH 分轨不合并；微博先跑访客会话 `POST visitor.passport.weibo.cn/visitor/genvisitor2` 取 `SUB`/`SUBP` 再调 `m.weibo.cn/statuses/show`（bid 是 base62 短码，按规则转 mid；`t.cn` / `mapp` 短链从跳转后页面找帖子 id，找不到交服务器兜底），取 `raw_text`（无则 `text` 去标签）、作者、九宫格 `pics[].large.url`（`pic_num>9` 重调取全量）、长文补调 `statuses/extend`、视频按 `mp4_720p_mp4 → stream_url_hd → mp4_hd_mp4 → stream_url → mp4_ld_mp4` 取 ≤720p、转发帖递归，有视频时再跑 `weibo.com` 访客流程 + `ajax` 的 `playback_list` 取高清（只在更清晰时替换），遇 418 退避重试；微博没有单独的音频取法，音频在视频文件里；图片逐张去 `ci.xiaohongshu.com` / `sns-img-bd` / `sns-img-al` 探测高清原图，实测像素与声明尺寸完全一致才算原图，否则标“预览图（1080）”。失败时如实返回原因，不编造内容。

解析链路：先手机直连（`wx.request` 从手机网络发出），直连失败再调 Vercel 的 `https://easydownload.xiaofucode.com/api/parse` 做服务器兜底；界面会说明本次是哪条链路的结果。

## 1. 注册小程序账号

1. 打开 [微信公众平台](https://mp.weixin.qq.com) → 注册 → 小程序，按提示填邮箱、密码、激活。
2. 主体信息登记：个人用身份证，企业用营业执照，按页面要求提交。
3. 填写小程序信息：名称建议 `EasyDownload`，简介写“小红书 / 抖音笔记解析，单条个人保存使用”，服务类目选**工具**。
4. 注册好后，登录小程序后台 → 开发 → 开发设置 → 记下 **AppID**。
5. 把本项目 `project.config.json` 里的 `"appid": "touristappid"` 换成你的真实 AppID。

## 2. 配服务器域名白名单

小程序后台 → 开发 → 开发设置 → 服务器域名。`request` 合法域名和 `downloadFile` 合法域名是**两份分开的配置，都要加**。每月可修改 5 次，改之前核对好再提交。

### request 合法域名（解析请求、服务器兜底用）

```
https://v.douyin.com
https://www.douyin.com
https://iesdouyin.com
https://www.iesdouyin.com
https://ttwid.bytedance.com
https://xhslink.com
https://xhslink.cn
https://www.xiaohongshu.com
https://www.rednote.com
https://ci.xiaohongshu.com
https://sns-img-bd.xhscdn.com
https://sns-img-al.xhscdn.com
https://sns-webpic.xhscdn.com
https://sns-webpic-qc.xhscdn.com
https://sns-video.xhscdn.com
https://sns-video-v28.xhscdn.com
https://aweme.snssdk.com
https://snssdk.com
https://douyinvod.com
https://zjcdn.com
https://douyinpic.com
https://douyincdn.com
https://pstatp.com
https://bytecdn.cn
https://v.kuaishou.com
https://www.kuaishou.com
https://m.gifshow.com
https://m.chenzhongtech.com
https://b23.tv
https://www.bilibili.com
https://api.bilibili.com
https://m.weibo.cn
https://weibo.com
https://visitor.passport.weibo.cn
https://passport.weibo.com
https://video.weibo.com
https://t.cn
https://mapp.api.weibo.cn
https://x.com
https://twitter.com
https://h5.pipix.com
https://m.toutiao.com
https://www.toutiao.com
https://vod.bytedanceapi.com
https://easydownload.xiaofucode.com
```

### downloadFile 合法域名（图片 / 视频 / 音频下载用）

```
https://ci.xiaohongshu.com
https://sns-img-bd.xhscdn.com
https://sns-img-al.xhscdn.com
https://sns-webpic.xhscdn.com
https://sns-webpic-qc.xhscdn.com
https://sns-video.xhscdn.com
https://sns-video-v28.xhscdn.com
https://sns-web-i10.rednotecdn.com
https://aweme.snssdk.com
https://douyinvod.com
https://zjcdn.com
https://douyinpic.com
https://douyincdn.com
https://pstatp.com
https://bytecdn.cn
https://tymov2.a.kwimgs.com
https://txmov2.a.kwimgs.com
https://v1.kwaicdn.com
https://p2.a.yximgs.com
https://tx2.a.yximgs.com
https://upos-sz-mirrorcosov.bilivideo.com
https://upos-hz-mirrorakam.akamaized.net
https://i0.hdslb.com
https://i1.hdslb.com
https://i2.hdslb.com
https://wx1.sinaimg.cn
https://wx2.sinaimg.cn
https://wx3.sinaimg.cn
https://wx4.sinaimg.cn
https://tva1.sinaimg.cn
https://f.video.weibocdn.com
https://video.twimg.com
https://pbs.twimg.com
https://v26-cdn-tos.ppxvod.com
https://v3-cdn-tos.ppxvod.com
https://p6-ppx-sign.byteimg.com
https://p3-ppx-sign.byteimg.com
https://p9-ppx-sign.byteimg.com
https://v5-tt.toutiaovod.com
https://v3-tt.toutiaovod.com
https://p3-sign.toutiaoimg.com
https://sf6-cdn-tos.toutiaostatic.com
https://easydownload.xiaofucode.com
```

X 的图片 / 视频在小程序里不走直连（国内打不开），改走 Vercel 服务器中转（/api/file），所以中转地址 `easydownload.xiaofucode.com` 也要进 downloadFile 白名单，否则 X 的图片 / 视频下不下来。

快手视频 / 封面 / 音频的子域名按实际出现的补加（微信不允许通配符；上面只列了 2026-12-01 沙箱实测出现过的几个，`p23.a.yximgs.com`、`p5.a.yximgs.com` 等同理）。

B 站视频直链的子域名也按实际出现的补加（`upos-*` 镜像域名很多，上面只列了 2026-12-01 沙箱实测出现过的两个；封面 `i0/i1/i2.hdslb.com` 同理，按报错里出现的域名补加）。

皮皮虾视频（ppxvod.com）与封面/头像（byteimg.com）的子域名也按实际出现的补加（上面只列了 2026-12-04 沙箱实测出现过的 `v26/v3-cdn-tos.ppxvod.com`、`p3/p6/p9-ppx-sign.byteimg.com`；`v*`、`p*` 的其他子域名按报错里出现的域名补加）。

今日头条视频（toutiaovod.com）与封面/头像（toutiaoimg.com、toutiaostatic.com）的子域名也按实际出现的补加（上面只列了 2026-12-04 沙箱实测出现过的 `v5-tt.toutiaovod.com`、`p3-sign.toutiaoimg.com`、`sf6-cdn-tos.toutiaostatic.com`；`v*`、`p*`、`sf*` 的其他子域名按报错里出现的域名补加）。头条的播放凭证接口 `vod.bytedanceapi.com` 也要进 request 白名单。

微博图片 / 视频的子域名也按实际出现的补加（上面只列了 2026-12-01 沙箱实测出现过的 `wx1–wx4.sinaimg.cn`、`tva1.sinaimg.cn`、`f.video.weibocdn.com`；`wx*`、`tva*`、`*.video.weibocdn.com` 的其他子域名按报错里出现的补加）。另外注意两点：小程序里 `wx.request` 的 `Cookie` / `User-Agent` 可能被微信改写或忽略，微博直连不一定每次都通，不通时自动走 Vercel 服务器兜底——但服务器兜底要有微博解析能力才行，需等下一次部署后才生效；部署前小程序端只有直连这一条路。

注意两点：

- 微信不允许通配符域名，`sns-video-v*.xhscdn.com` 这类要按实际出现的子域名一个一个加。清单里已列出 `v28`；如果以后某个 Live 视频或动图用了新的子域名，按报错里出现的域名补加即可。
- 页面里的 `<image>`、`<video>` 组件直接显示图片和视频，不走 `wx.request`，不用配白名单。

## 3. 导入微信开发者工具

1. 下载安装[微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)。
2. 打开开发者工具 → 导入项目 → 项目目录选本文件夹 → AppID 填你的真实 AppID（或先用测试号）→ 导入。
3. 点“编译”，在模拟器里先看首页能不能正常显示。
4. 点“预览”，用微信扫码，在真机上测试（见下一节）。开发阶段也可以直接用“真机调试”。

## 4. 真机测试方法

在真机（自己的手机、自己的网络）上按下面清单测，模拟器和沙箱都代替不了这一步。

回归链接（真实链接）：

1. 抖音图文：`https://v.douyin.com/P8U6fPHgRn8/`（作者呆呆颠，1 张图 1760×3011）
2. 抖音图文：`https://v.douyin.com/oW_HDMIMSPU/`（Small牛的图文作品）
3. 快手视频：`https://v.kuaishou.com/KuPc5nPF`（作者秀妍日记，文案“哥哥我会魔法一人就能变成两”，沙箱已验证出无水印视频 + 封面 + 音频）
4. 哔哩哔哩单 P：`https://www.bilibili.com/video/BV1toVL64ENg`（无语了，这傻大橘，26 秒，沙箱已验证出 720P 单文件 MP4 + 封面）
5. 哔哩哔哩多 P：`https://www.bilibili.com/video/BV13v411v7Zo`（何同学 2P，沙箱已验证 P1/P2 各取到流，P1 1080P、P2 1080P；另需贴一条真实 `b23.tv` 短链验证短链跳转，沙箱里没有真实短链可验）
6. 微博图文：`https://m.weibo.cn/status/5155768539808352`（作者神奇海螺，文案“一股无名火，上吊都没力了🤡”，2 张图；2026-12-01 沙箱已验证访客会话 + show 取数成功，`bid PnoNfF9Be ↔ mid 5155768539808352` 换算一致，`large.url`（mw2000）与同 pid 的 `/large/` 地址字节完全一致；视频帖、高清、`t.cn` / `mapp` 跳转、转发帖 / `>9` 图 / 长文边界没有真实链接可验，需贴真实链接验证）

检查清单：

- [ ] 两条链接都能解析出标题、作者、文案和图片；第 1 条应为 1 张图，标记为原图或预览图（以实测像素为准）。
- [ ] 解析成功跳到结果页（独立一页）：顶部是“解析成功”绿标签 + 大号数字，作者标题、下载按钮、图片，文案沉底；点顶部“← 重新解析”回首页，输入框是空的。
- [ ] B 站两条链接都能解析出标题、UP 主、简介、封面和视频；第 5 条应显示 2 个分 P，切换到 P2 后视频是 P2 的内容；分 P 名、时长、清晰度与 B 站 App 里一致。
- [ ] B 站视频点“下载视频”能存进相册；注意直链有效期短，解析后尽快下载，隔久了要重新解析一次；从历史页点一条 B 站记录进结果页时也会重新解析拿新直链。
- [ ] 点单张“保存”，相册里出现这张图；提示里写明了文件名和大小。
- [ ] 有视频的帖子点“下载视频”，视频存进相册。
- [ ] 点“全部下载”，提示条逐张走进度，最后提示完成；失败的张数如实报出来。
- [ ] 点“复制文案”，粘贴到别处能看到标题 + 正文 + 标签。
- [ ] 底栏点“历史”进历史页，点一条记录进它的结果页；单条右边的“删除”删一条，右上角“清空历史”清掉全部；历史 tab 上的角标数字和条数一致。
- [ ] “保存文案 .txt”按钮按手机规则隐藏了（网页端保留），结果页里没有这个按钮；功能代码和单测还在，需要时恢复一行 wxml 即可。
- [ ] 故意用一条已失效的链接，确认报错是诚实的失败原因，没有编出假内容。
- [ ] 如果某次结果页显示“已改用服务器解析”，说明直连那次被拦了、兜底接手了，这是正常现象。

## 5. 提审注意事项

- 服务类目选**工具**，不要选与实际功能无关的类目。
- 不要在名称、简介、页面文案里出现“批量去水印”“去重”“聚合解析”“一键搬运”这类表述。首页已写明“仅供个人保存使用，请尊重原创，不要商用和批量搬运”，不要删掉这句。
- 功能边界就是单条、个人、非商用：一次只解析一条链接，不做批量入口，不做去重。
- 提交审核时如实写测试说明，附上面第 4 节的两条回归链接，说明是单条个人保存用途。
- 审核一般 1-7 个工作日；如果被拒，按反馈意见改了再提，不要反复提交同一版。

## 6. 已知限制（先说清楚，不夸大保证）

- **平台规则会变**：小红书、抖音的页面结构和拦截策略会调整，解析可能突然失效，需要有人跟进修。解析失败是常态，工具里已留了失败提示和重试入口。
- **B 站补充**：`view` 接口在机房 IP 上会被 `-412` 拦截（2026-12-01 沙箱 3/3 被拦），工具会改读视频页兜底；手机网络下哪条通以真机实测为准。匿名清晰度按视频而定（实测有 720P 也有 1080P），1080P+ / 大会员内容匿名拿不到；直链约 25 分钟后可能失效，解析后尽快下载；DASH 分轨不合并；B 站图文 / 专栏不在视频解析路径内。`b23.tv` 短链只在单测里用合成数据覆盖过跳转识别，没有真实短链可验。
- **手机 IP 也偶尔会被拦**：小程序请求从手机网络发出，被拦概率比机房 IP 小很多，但不是零。直连失败时会再走 Vercel 服务器兜底；两条都失败就如实报错，换个网络或过一会儿再试。
- **小程序审核有被拒风险**：去水印、解析下载是敏感类目，工具本身不违法，但已有法院判例认定突破平台下载限制的去水印工具构成不正当竞争、判赔。微信对工具类小程序审核偏严，有被拒或之后被下架的可能。第 5 节的做法能降低风险，不能保证一定过审。
- **文案 .txt 不能直接下载到系统“文件”App**：小程序没有网页那样的下载能力。“保存文案 .txt”是先把标题 + 正文 + 标签 + 原链接写成一个 .txt，存到小程序本地用户目录（文件名用标题前 30 字，非法字符去掉，空标题时叫“文案.txt”），再用 `wx.openDocument` 打开；打开后请在系统分享菜单里自行保存 / 分享。另外 `wx.openDocument` 对 txt 的支持以真机实测为准，如果真机上打不开，会有明确的失败提示（不是静默失败），备选方案是改走分享文件。**按钮按手机规则隐藏**：结果页里不放“保存文案 .txt”按钮（网页端保留）；`utils/copytxt.js`、结果页的 `onSaveCopyTxt` 方法和单测都还在，需要时恢复一行 wxml 即可。
- **音频进不了相册**：相册只能存图片和视频。音频用“下载音频”会存到小程序本地文件，并在提示里如实说明去向。
- **没有打包 ZIP**：小程序里无法生成 ZIP，全部下载是逐张存进相册；动图 / Live 视频请点单张按钮保存。
- **User-Agent 可能被微信改写**：代码里按手机 UA 发请求，但微信可能改写请求头，以真机实际发出的为准；决定解析成败的关键是请求从手机网络发出，而不是 UA 字符串本身。
- **抖音 ttwid 与 Cookie 请求头需真机验证**：抖音解析先向 `ttwid.bytedance.com` 注册 `ttwid`（已加进上面白名单），再带 `Cookie: ttwid=<值>` 抓干净分享页。沙箱机房 IP 上这条路已验证能拿到数据（裸抓短链只回 75KB 空壳页，带 ttwid 抓干净页回 133KB 且 `videoInfoRes` 在），但小程序里两点不确定：`wx.request` 的响应头里 `Set-Cookie` 是否可读、发 `Cookie` 请求头时微信是否改写 / 忽略。代码里照常发，真机上以实测为准——如果真机上抖音仍报 403 / 空壳页，先看是不是 `ttwid` 没注册上（注册接口本身也可能被拦），再看是不是 Cookie 没发出去；ttwid 只存在 `wx` 存储 / 内存里，不会写进文件或仓库。

## 7. 本地自查（开发者用）

```bash
# 全部 JS 语法检查
node --check app.js
node --check utils/parse.js
node --check utils/core/parse-core.js
node --check utils/copytxt.js
node --check utils/store.js
node --check utils/toast.js
node --check utils/history.js
node --check pages/index/index.js
node --check pages/result/result.js
node --check pages/history/history.js
node --check test/test-parse.js

# 全部 JSON 校验
node -e "for (const f of ['app.json','project.config.json','sitemap.json','pages/index/index.json','pages/result/result.json','pages/history/history.json']) JSON.parse(require('fs').readFileSync(f,'utf8')); console.log('JSON OK')"

# 单测（mock wx，合成数据用例 + 一次真实 Vercel 兜底调用，只记录结果）
node test/test-parse.js
```
