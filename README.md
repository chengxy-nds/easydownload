# Super 下载

小红书 + 抖音笔记解析工具。粘贴链接或 App 分享文案，解析标题、作者、文案、图片、视频，一键下载到本地。

## 功能

- **解析**：小红书读页面 `__INITIAL_STATE__` 的 `noteDetailMap`，取 `imageList` 原图与 `video.media.stream` 视频地址；抖音跟随短链拿到 `aweme_id`，读视频页 / 详情接口的 `play_addr`，`playwm` 转 `play` 得到无水印原地址。
- **高清原图**：每张图用原始 key 去 `ci.xiaohongshu.com` / `sns-img-bd.xhscdn.com` / `sns-img-al.xhscdn.com` 探测原图，候选地址必须真实存在、是图片、像素与声明尺寸完全一致才算原图，否则标为「预览图（1080）」。
- **都能下载**：封面、文案（复制 / .txt）、图片、视频、音频（抖音独立 BGM 地址；小红书视频音频在视频文件里）、Live 视频。
- **下载方式**：保存走 `/api/file` 真实下载链接（`Content-Disposition: attachment`），直接下载到本地，**不用 `navigator.share`，不弹分享面板**。每次保存都有明确提示：成功写文件名和大小，失败写原因。
- **全部下载**：弹 toast 显示「正在下载第 X 张 / 共 N 张」，逐个顺序下载，下完关闭 toast；打包 ZIP 另外保留（服务端打包）。
- **界面简洁**：只留输入框 + 解析、标题文案、图片网格、下载；历史默认收起。

## 本地运行

```bash
npx vercel dev
```

零依赖，纯 Node Serverless Functions（`api/`）+ 静态前端（`public/`），可直接部署到 Vercel。

## 注意

小红书 / 抖音会对机房 IP 返回 404 / 空壳页，解析失败时会如实返回原因，不编造内容；在真实网络（手机 / 家用宽带）上解析成功率更高。
