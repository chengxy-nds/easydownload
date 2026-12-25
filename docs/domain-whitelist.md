# 域名白名单

> 统一记录 EasyDownload 用到的全部域名白名单。微信小程序的白名单在微信公众平台后台提交，**每月最多改 5 次**，要一次提交齐；网页 `/api/file` 代理的白名单在代码 `api/_cdn.js` 里，改代码即生效。

## 一、小程序 request 白名单（wx.request）

小程序直接发请求的域名。解析走 Vercel API，所以 `easydownload.xiaofucode.com` 必须在列。

| 域名 | 用途 |
|---|---|
| `easydownload.xiaofucode.com` | Vercel API（解析、文件代理） |
| `x.com` | X |
| `twitter.com` | X |
| `h5.pipix.com` | 皮皮虾 |
| `m.toutiao.com` | 今日头条 |
| `www.toutiao.com` | 今日头条 |
| `vod.bytedanceapi.com` | 今日头条视频接口 |
| `zjcdn.com` | 剪映视频（干净原片，`v5-dy-ov-experiment.zjcdn.com`） |
| `vlabvod.com` | 剪映音频（`v26-jianying.vlabvod.com` 等） |
| `haokan.baidu.com` | 好看视频 |
| `h5.weishi.qq.com` | 微视 |
| `m.weishi.qq.com` | 微视（分享页 302 落点） |
| `h5.izuiyou.com` | 最右 |
| `h5.ippzone.com` | 皮皮搞笑 |
| `tv.cctv.com` | 央视 |
| `news.cctv.com` | 央视（新闻文章视频） |
| `api.cntv.cn` | 央视接口 |
| `vdn.apps.cntv.cn` | 央视视频信息接口 |
| `m.yangshipin.cn` | 央视频 |
| `w.yangshipin.cn` | 央视频（桌面分享页） |
| `playvv.yangshipin.cn` | 央视频视频接口（浏览器通道用） |
| `www.pearvideo.com` | 梨视频（分享页 + videoStatus.jsp） |
| `pd.qq.com` | 腾讯频道（分享页） |
| `m.oasis.weibo.cn` | 绿洲（分享页） |
| `www.meipai.com` | 美拍（分享页） |
| `peiyinxiu.com` | 配音秀（分享页 + 合并接口） |
| `api.kmovie.gifshow.com` | 快影（模板 API） |
| `share.kwaiying.com` | 快影（分享页） |
| `novelquickapp.com` | 红果短剧/漫剧（分享链接落地页） |
| `hongguoduanju.com` | 红果短剧/漫剧（播放页/详情页/评论接口/公开视频） |

## 二、小程序 downloadFile 白名单（wx.downloadFile，保存到相册）

保存图片/视频/音频到相册时，文件所在域名必须在列。

| 域名 | 用途 |
|---|---|
| `easydownload.xiaofucode.com` | 经代理下载的文件 |
| `video.twimg.com` | X 视频 |
| `pbs.twimg.com` | X 图片 |
| `v26-cdn-tos.ppxvod.com` | 皮皮虾视频 |
| `v3-cdn-tos.ppxvod.com` | 皮皮虾视频 |
| `p3-ppx-sign.byteimg.com` | 皮皮虾图片 |
| `p6-ppx-sign.byteimg.com` | 皮皮虾图片 |
| `p9-ppx-sign.byteimg.com` | 皮皮虾图片 |
| `v5-tt.toutiaovod.com` | 今日头条视频 |
| `p3-sign.toutiaoimg.com` | 今日头条图片 |
| `sf6-cdn-tos.toutiaostatic.com` | 今日头条静态资源 |
| `zjcdn.com` | 剪映视频（干净原片） |
| `vlabvod.com` | 剪映音频 |
| `v.weishi.qq.com` | 微视视频 |
| `xp.qpic.cn` | 微视封面 |
| `web-v01.izuiyou.com` | 最右视频 |
| `web-f01.izuiyou.com` | 最右封面 |

> 好看视频、皮皮搞笑的视频 CDN 子域名不固定（`vd*.bdstatic.com`、`video01/video03.szsttkj.com`），小程序白名单不支持通配符，所以这两个平台在小程序里走 Vercel `/api/file` 中转（已在 `miniprogram/utils/parse.js` 的 `PROXIED_PLATFORMS` 里），不用加下载域名。央视、央视频同理（`vod.cntv.cdn20.com`、`mp4outplaycloud-cdn.ysp.cctv.cn` 及封面 `p*.img.cctvpic.com`），也走 `/api/file` 中转。腾讯频道同理（视频 `qchannelvideo.photo.qq.com` + 封面 `channel.qpic.cn` / `channelgz.photo.store.qq.com` 按帖子轮换），也走 `/api/file` 中转。绿洲同理（视频 `oasis.video.weibocdn.com` 会 302 到 `aliproxy.video.weibocdn.com`），也走 `/api/file` 中转。美拍同理（视频 `mvvideo*` / 签名地址 `mvvideoshare*` / 封面 `mvimg*` 均为编号子域名），也走 `/api/file` 中转。配音秀同理（视频 `video*` / 封面 `img*` 编号按作品轮换），也走 `/api/file` 中转；且合并接口必须带 Referer，小程序端不能设 Referer，走 Vercel 兜底解析。微信视频号同理：解析只能在服务端跑（免费代理优先、元宝 cookie 兜底），小程序走 Vercel `/api/parse`，媒体走 `/api/file` 中转，加密视频走 `/api/channels-file` 解密代理，不用新增小程序白名单域名。红果短剧/漫剧同理走中转（封面在 `p*-novel(-sign).byteimg.com` 编号子域名上，30 秒试看在 `v3-share.qznovel.com`），不用加下载域名；但小程序直连解析要上面一表里的 `novelquickapp.com`、`hongguoduanju.com` 两个 request 域名，没加之前自动走 Vercel 兜底解析，下次批量提交白名单时一起加。

## 三、网页 `/api/file` 代理白名单（代码 `api/_cdn.js`）

网页端下载/预览走 `/api/file` 代理时允许的域名，按平台分组，代理按分组带对应 Referer。改这里要改代码重新部署，不走小程序后台。

| 平台 | Referer | 域名 |
|---|---|---|
| 快手 | `https://www.kuaishou.com/` | `kuaishou.com`、`kwimgs.com`、`kwaicdn.com`、`yximgs.com` |
| 哔哩哔哩 | `https://www.bilibili.com/` | `bilivideo.com`、`bilivideo.cn`、`hdslb.com`、`bilibili.com`、`akamaized.net` |
| 微博 | `https://weibo.com/` | `sinaimg.cn`、`weibocdn.com` |
| 抖音 | `https://www.douyin.com/` | `douyin.com`、`douyincdn.com`、`douyinpic.com`、`douyinvod.com`、`zjcdn.com`、`bytecdn.com`、`bytecdn.cn`、`pstatp.com`、`snssdk.com`、`iesdouyin.com`、`toutiao.com` |
| 剪映 | `https://lv.ulikecam.com/` | `vlabvod.com` |
| 小红书 | `https://www.xiaohongshu.com/` | `xhscdn.com`、`rednotecdn.com`、`xiaohongshu.com` |
| X | `https://x.com/` | `twimg.com`、`x.com`、`twitter.com` |
| Instagram | `https://www.instagram.com/` | `cdninstagram.com`、`fbcdn.net`、`instagram.com` |
| Reddit | `https://www.reddit.com/` | `redd.it`、`redditmedia.com`、`redditstatic.com`、`reddit.com` |
| TikTok | `https://www.tiktok.com/` | `tiktokcdn.com`、`tiktokcdn-us.com`、`tiktokcdn-eu.com`、`tiktokv.com`、`tiktok.com`、`muscdn.com`、`musical.ly`、`ibytedtos.com`、`byteoversea.com` |
| 皮皮虾 | `https://h5.pipix.com/` | `ppxvod.com`、`byteimg.com` |
| 今日头条 | `https://m.toutiao.com/` | `toutiaovod.com`、`toutiaoimg.com` |
| 好看视频 | `https://haokan.baidu.com/` | `bdstatic.com`、`baidu.com`、`bdimg.com`（评论头像 `himg.bdimg.com`） |
| 微视 | `https://h5.weishi.qq.com/` | `v.weishi.qq.com`、`xp.qpic.cn`、`qpic.cn` |
| 最右 | `https://h5.izuiyou.com/` | `izuiyou.com` |
| 皮皮搞笑 | `https://h5.ippzone.com/` | `szsttkj.com`、`ippzone.com` |
| 央视 | `https://tv.cctv.com/` | `cntv.cn`、`cctv.com`、`cctvpic.com`、`cntv.cdn20.com` |
| 央视频 | `https://m.yangshipin.cn/` | `ysp.cctv.cn`、`yangshipin.cn` |
| 梨视频 | `https://www.pearvideo.com/` | `pearvideo.com`（视频 `video.pearvideo.com` + 封面 `image*.pearvideo.com`） |
| 腾讯频道 | `https://pd.qq.com/` | `qchannelvideo.photo.qq.com`（视频）、`channel.qpic.cn` / `channelgz.photo.store.qq.com`（封面，两个域名按帖子轮换）、`thirdqq.qlogo.cn`（评论头像）、`channelr.photo.store.qq.com`（评论表情图） |
| 绿洲 | `https://m.oasis.weibo.cn/` | `oasis.video.weibocdn.com`（视频）、`aliproxy.video.weibocdn.com`（302 落点）、`lz.sinaimg.cn`（图片/封面） |
| 美拍 | `https://www.meipai.com/` | `meitudata.com`（视频 `mvvideo*` / 签名地址 `mvvideoshare*` / 封面 `mvimg*` / 头像 `maavatar*`）、`meitubase.com`（`cracl` 中转） |
| 配音秀 | `https://peiyinxiu.com/` | `peiyinxiu.com`（视频 `video*` / 封面 `img*`，编号按作品轮换） |
| 快影 | `https://share.kwaiying.com/` | `ali-ky.video.yximgs.com`（视频）、`ali-ky.static.yximgs.com`（封面）、`p4-ky.wsukwai.com` / `p5-ky.wsukwai.com`（头像/备用封面） |
| 微信视频号 | `https://channels.weixin.qq.com/` | `finder.video.qq.com`（视频/封面）、`wx.qlogo.cn`（头像） |
| 红果短剧/漫剧 | `https://hongguoduanju.com/` | `hongguoduanju.com`（第 1 集全长/试看公开文件）、`novelquickapp.com`（分享页）、`qznovel.com`（30 秒试看 `v3-share.qznovel.com`）、`fqnovelpic.com`（评论头像）；封面 `byteimg.com` 已在皮皮虾组放行 |

## 待办

- 小程序白名单一次提交：把上面一、二两表里还没加的域名（X、皮皮虾、头条、剪映的 `zjcdn.com` / `vlabvod.com`、好看视频、微视、最右、皮皮搞笑、央视、央视频）一次性在微信后台提交。每月限 5 次修改，不要分开提。
- 剪映干净视频在小程序里直接走 `zjcdn.com` 播放/保存，白名单加好后需在开发者工具重新编译并真机验证。
- 新接的 4 个平台（好看视频、微视、最右、皮皮搞笑）白名单加好后，同样需在开发者工具重新编译并真机验证；好看视频、皮皮搞笑在小程序里走 `/api/file` 中转，验证时确认中转下载到相册正常。
- 央视、央视频白名单加好后，同样需在开发者工具重新编译并真机验证；两个平台在小程序里走 `/api/file` 中转，验证时确认中转下载到相册正常。央视只支持新闻联播及分段短片的 MP4（其他栏目只有 HLS，暂不支持）；央视频走服务端浏览器通道，小程序解析走 Vercel。
