# 视频生成器

本地多账号视频生成桌面软件：使用者在本机填自己的豆包、即梦国内版账号，
软件在本机用浏览器自动生成视频，视频保存在本机，不需要服务器。
使用人数不设限制，每个人在自己电脑上用自己的账号。

一套代码出三个安装包：Windows x64、Mac arm64（M 芯片）、Mac x64（Intel）。

## 现在做到哪一步

阶段 A（骨架）已完成：界面、打包、自动更新、账号登录保存。
生成链路（豆包 / 即梦提交生成、轮询、下载）是阶段 B / C，还没做——
任务页的提交按钮现在是禁用的，并注明了“阶段 B 接入”。

## 开发运行

```bash
npm install
npx playwright install chromium   # 开发用的浏览器，只装一次
npm run dev                       # 启动开发版（热更新）
npm run build                     # 类型检查 + 打包出 out/
npm run typecheck                 # 只做类型检查
npm start                         # 用打包好的 out/ 直接启动（先 npm run build）
```

Linux 下没有显示器时，用 `xvfb-run -a npm run dev` 启动验证。
如果开发机是 root 身份，Electron 会拒绝启动，要加 `--no-sandbox`：
`xvfb-run -a ./node_modules/.bin/electron --no-sandbox out/main/index.js`
（用户电脑上不是 root，不用加这个参数。）

## 打包

```bash
npm run dist        # 按当前系统出包（Linux 上只能出 Linux 包，用来冒烟验证）
npm run dist:win    # Windows x64 NSIS 安装程序
npm run dist:mac    # Mac arm64 + x64 dmg
```

注意：这台开发机是 Linux，打不了 Mac 包，打 Windows 包也要 Wine。
真正的三个安装包走 CI 出（见下）。

### 签名（第一版先不做）

- Mac 没签名：用户打开 dmg 安装时会弹 Gatekeeper 提示，右键 → 打开即可。
  以后要签名：开 Apple Developer 账号（99 美元/年），在 CI 里配
  `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`，
  并在 `electron-builder.yml` 里加 identity / notarize 配置。
- Windows 没签名：安装时会弹 SmartScreen 警告，点“更多信息 → 仍要运行”即可。
  以后要签名：在 `electron-builder.yml` 的 `win` 一节加 certificateFile，
  证书放 CI 的 secret 里。

## CI 出包

`.github/workflows/build.yml`：推一个 `v*` 标签（如 `v0.1.0`）后，
GitHub Actions 自动在 macOS 和 Windows 上打包，并把三个安装包发到
GitHub Release 里。electron-updater 就是从这个 Release 取更新的。

发版流程：

```bash
git tag v0.1.0
git push origin v0.1.0
```

## 更新源填哪里

自动更新走 GitHub Releases，地址在 `electron-builder.yml` 的 `publish` 一节：

```yaml
publish:
  provider: github
  owner: liweicongcn-bit
  repo: desktop-video-app
```

仓库还没建：先在 GitHub 上新建一个叫 `desktop-video-app` 的仓库，
把代码推上去，下次打包的更新源就对了。`autoUpdater` 在打包版里启动时自动查一次，
设置页也可以手动点“检查更新”。

## 账号数据存在本机哪里

- 账号记录：`userData/accounts.json`（只有平台、名字、配置目录路径、状态，**没有密码**）
- 浏览器配置目录（含登录状态）：`userData/profiles/<平台>/<账号 id>/`
- 设置：`userData/settings.json`
- 视频：设置页选的输出文件夹，默认是系统“视频”文件夹下的“视频生成器”
- 浏览器（Playwright Chromium）：`~/.cache/ms-playwright`，第一次用时下载

`userData` 的位置：Windows 是 `%APPDATA%/视频生成器`，
Mac 是 `~/Library/Application Support/视频生成器`。

除了检查更新时访问 GitHub Releases，软件没有任何对外网络请求；
账号登录信息不上传到任何地方。

## 技术选型

- Electron + TypeScript + React + Vite（electron-vite）
- 浏览器自动化：Playwright（`launchPersistentContext`，每个账号独立配置目录）
- 打包：electron-builder；自动更新：electron-updater（GitHub Releases）
- 不存密码：登录在弹出的浏览器窗口里由用户自己扫码完成，
  软件只保存浏览器配置目录；登录状态由浏览器自己加密存在本机。

## 以后加新平台

看 `src/drivers/README.md`：实现 `PlatformDriver` 接口（提交任务、查进度、
拿结果、检查登录态），再在主进程注册一次，不用改账号、队列、界面。
