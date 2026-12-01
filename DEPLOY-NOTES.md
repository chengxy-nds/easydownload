# 部署备忘（给后续 agent）

项目已完成并本地验证通过，提交在本地 git（commit 77a6ef6），
位置：`~/workspace/super-download`。

## 卡住的两件事（都不是代码问题）

### 1. GitHub 仓库建不了 —— App 令牌无权在个人账号下建仓库
- 身份已核实：`get_me` = chengxy-nds（程序员小富），https://github.com/chengxy-nds
- `super-download` 仓库不存在（search + get_file_contents 均为 0 结果 / 404）。
- `create_repository` 两次均失败：
  - 个人账号：`POST https://api.github.com/user/repos: 403 Resource not accessible by integration`
  - 当作 org 传 `organization=chengxy-nds`：`404 Not Found`（它不是 org）
- 原因：GitHub App 令牌不能通过 API 在个人账号下创建仓库，只有 OAuth 用户令牌可以。
- 下一步（需 parent / 用户在浏览器里做一次）：在 github.com 上新建空的公开仓库
  `chengxy-nds/super-download`（不勾选 README），建好后用 GitHub connector
  `push-files` 把 `~/workspace/super-download` 的内容推上去（main 分支），
  再用 `get_file_contents` 核对远程文件。

### 2. Vercel 部署 403 —— 令牌没有团队 scope
- Vercel 已连接：用户 xinzhifu1@gmail.com，个人团队 `xinzhifus-projects`
 （team_evjzoRWtQtdqyVYdd2AbSBvA，Hobby 计划）。
- `create_deployment`（带 / 不带 teamId 均试过）、`list_projects` 均返回 403：
  `Not authorized: Trying to access resource under scope "xinzhifus-projects".
  You must re-authenticate to this scope or use a token with access to this scope.`
- 工具建议的补救 `authorize_team_access` 在 MCP 工具列表和 CLI wrapper 里都不存在；
  `vercel refresh` 已试过，无效；`list_teams` 可用（返回空）。
- 下一步：需拿到团队 scope 授权（重新走一次带团队授权的 Vercel OAuth，
  或用户在 Vercel Dashboard 里直接 Import 上述 GitHub 仓库部署），
  授权通过后重试 `create_deployment`（直传文件，脚本在 `/tmp/deploy-vercel.js`）
  或 `create_git_project`（repo=`chengxy-nds/super-download`）。

## 已验证（本地）
- `node --check` 全部通过；全项目无 `navigator.share` / `canShare`。
- parse：空输入/非法输入返回正确错误；北海公园真链接在沙箱机房 IP 下
  拿到 200 空壳页，诚实返回 `note_unavailable`，不编造内容。
- file：小红书 favicon 经 `/api/file` 返回 200 + `Content-Disposition: attachment`，4286 字节；
  非白名单域名返回 400。
- zip：两个 favicon 打包，Python zipfile 校验通过，CRC 全部正常。
- 静态页 index.html / app.js / styles.css 本地 200。
- 注意：Vercel 也是机房 IP，小红书解析在 Vercel 上同样可能被拦，
  上线后需在用户手机真实网络上实测解析。

## 抖音 ttwid（2026-12-01，本地改动未推 GitHub、未部署）

- 改动：`api/parse.js`（+81/−33）新增 `registerTtwid()` / `getTtwid()`，`parseDouyinNotePage`
  改为 `parseDouyinSharePage`；`README.md` 补了抖音 ttwid 说明。其它平台、样式、
  返回字段、版本号一律未动。
- 机制：注册一次（`POST ttwid.bytedance.com/ttwid/union/register/`，body 见 README），
  成功取 `Set-Cookie` 里的 ttwid URL-decode 后用，内存缓存，不写文件、不持久化、
  不需要 key；分享页没取到数据时重注册一次再试；注册失败走老报错。
  必须抓干净地址 `iesdouyin.com/share/note/<id>/` 或 `/share/video/<id>/`，
  带移动 UA + `Cookie: ttwid=<值>`；桌面 UA 只返回 JSVM 反爬壳，
  短链跳转落地的带跟踪参数地址即使带 Cookie 也拿不到数据。
- 本地实测通过（`node --check` 通过；直接调真实 handler）：
  图文 `https://v.douyin.com/P8U6fPHgRn8/` 成功（noteType=image、1 张图、作者呆呆颠）；
  视频 `https://v.douyin.com/HuT9132ZQGI/` 成功（noteType=video、作者陈天睡大觉、
  无水印播放地址正常）。
