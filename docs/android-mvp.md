# Android MVP 纵向切片（第 4 步）

在探针 GO（见 [android-runtime-spike.md](android-runtime-spike.md)）与
in-process 运行时（见 [android-in-process-runtime.md](android-in-process-runtime.md)）
之后，把真实应用接到 Android：

- `android-node/index.js`：插件入口。`require('bridge')` → 用
  `app.datadir()` 下的 `tavern-harness/`（SQLite、skills）与
  `tavern-harness-workspace/`（sandbox 工作区）设置环境变量 →
  `startLocalServer({ runtime: 'in-process', platform: 'android' })`。
- `scripts/build-android-runtime.mjs`：`vite build` 之后把
  `server/`、`persistence-server.mjs`、`sandbox-server.mjs`、`voice-server.mjs`
  与前端 `dist`（`web/`）装进 `dist/nodejs/`。入口脚本是 CommonJS
  （`package.json` 没有 `"type": "module"`），server 仍是 ESM。
- `public/android-bootstrap.html`：`capacitor.config.ts` 的默认配置是
  `server.url = http://127.0.0.1:8765`、`errorPath = android-bootstrap.html`、
  `Nodejs.startMode = 'auto'`。这个本地 origin 的引导页轮询
  `http://127.0.0.1:8765/health`（`no-cors` 探活）后 `location.replace`
  到 Node 的 origin。`MainActivity.load()` 在 Bridge 创建后立刻停掉
  `loadUrl(server.url)`（此时 Node 还没 listen），改为直接加载引导页，所以
  第一帧不会出现 Chromium 的 `ERR_CONNECTION_REFUSED` 错误页；之后主 frame
  再出错时 Capacitor 的 `errorPath` 仍会回到这个引导页。
- 构建命令：

  ```bash
  npm run android:sync     # vite build + 组装 dist/nodejs + cap sync android
  (cd android && ./gradlew :app:assembleDebug)
  adb install -r android/app/build/outputs/apk/debug/app-debug.apk
  adb shell am start -n com.rannichan.tavernharness/.MainActivity
  ```

  `android:sync` 之后 `android/app/src/main/assets/public/` 含
  `index.html`、`android-bootstrap.html`、`nodejs/{index.js,package.json,server,web,...}`。
  探针模式仍可用 `TAVERN_CAPACITOR_WEB_DIR=android-probe/web` 复现。

## 在 API 37 ATD 模拟器上验证过的内容

环境：`android-37.0 aosp_atd arm64-v8a` 模拟器（4 KB 页，userdebug），debug APK。
验证方式：adb logcat + `run-as` 读文件/拉 SQLite + `adb forward 9222` 后通过
Chrome DevTools Protocol 在 WebView 里执行 JS（`screencap` 在这台无窗口模拟器
上全黑，不能用；DOM/状态通过 CDP 读取）。

| 项 | 验证 | 结果 |
| --- | --- | --- |
| 启动 | 安装、force-stop 后 `am start -W` | `TotalTime ≈ 1.1 s`；Node 日志 `[tavern-android] local service ready at http://127.0.0.1:8765/`；WebView URL `http://127.0.0.1:8765/`、title `Tavern Harness`；DOM 渲染出 Chat 页 |
| Provider 设置 | CDP 点 Settings → Add Provider，填 Name / Base URL / API Key，点 Test | 页面出现 `MODELS: mock-gpt`（mock `/v1/models` 收到 Bearer key） |
| Provider 持久化 | 点 Save，`/api-v3/records/list`（collection `providers`）与设备上的 SQLite 文件 | `providers|1|{"name":"Mock Tavern",...}`；force-stop 重启后仍在（Settings 里可见） |
| 聊天 | 建会话 “Android Smoke”（Tavern Keeper），发 “Hello Tavern Keeper, this is Android!” | mock `/v1/chat/completions` 收到 streaming 请求，页面渲染回复 “Hello from the mock tavern! The Android runtime works.”，耗时 170ms |
| 纯 JS 工具 | mock 返回 `roll_dice`（2d6+1）tool_call → App 执行 → 第二轮请求带 `role: tool` 结果 | 页面出现 `Tool result received: 2d6+1: [1, 1] +1] = 3`；第二轮请求 tools 仍为 24 个 |
| 脚本工具（shell） | 设备上 `POST /api-v2/exec`：`pwd`、`mkdir`、`echo … \| tr … > file`、`cat`、`ls`；`rm -f` 走确认票据；`sleep 20` 超时 | 均 200，输出/落盘文件正确；非白名单 → `needConfirm` → `/api-v2/approve` → 带票据重发成功；5s 后返回 `Command timed out (5000ms)`，无残留进程 |
| 文件工具 | WebView 同源 `POST /api-v2/file_write` / `file_read` / `file_list` | 都是 200；文件读回一致，`file_list` 列出 `android-check.html` |
| 文件预览 | `GET /api-v2/preview/1/android-check.html` | 200 `text/html; charset=utf-8`，响应注入了 `tavern-display-bridge` 脚本 |
| 工具/文件落盘 | 设备 `files/tavern-harness-workspace/...` | sandbox 工作区位于 app 持久目录；每启动不丢 |

（Provider 测试用 mock OpenAI 服务；因为本次 ATD 模拟器里 `10.0.2.2:8799` 的 TCP
不通（ICMP 可通），用 `adb reverse tcp:8799 tcp:8799` 把宿主 mock 映射到设备的
`127.0.0.1:8799`，所以 Base URL 是 `http://127.0.0.1:8799/v1`。这是测试环境
细节，产品应支持真实可达的局域网/公网 Provider。）

## 本轮踩到并修掉的 Android 兼容问题

- **`os.tmpdir()` 在嵌入 Node 里返回 `/tmp`（不可写）**：sandbox-server
  启动时 `mkdtempSync(join(tmpdir(), ...))` 抛 `EACCES`，`/api-v2/file_*` 全部
  503。改为 `env.TMPDIR || tmpdir()`（插件的 `TMPDIR` 是应用 cache 目录）。
  普通 Node 行为不变。
- **force-stop 后写锁残留**：force-stop 不会执行 `close()`，SQLite 里的
  `write_lock` 还留着；下次启动 App 显示 “In use elsewhere / Click to take
  control”。**已修复**：Android 的 Node 入口每次新进程启动只清理自己的残留
  `write_lock`；桌面端多浏览器共享时的写锁语义保持不变。
- **`screencap` 全黑**：无窗口 + `-gpu swiftshader_indirect` 模拟器的截图
  问题，非应用问题；用 CDP 读 DOM 验证（CDP `Page.captureScreenshot` 也挂起）。
- **脚本工具报 `ERROR: Local command service is not running`**：`platform === 'android'`
  的 `shell` 能力闸门让 `/api-v2/exec` 返回 501 `shell_unavailable`，而前端
  `detectSandbox` 只看 `resp.ok`，把“能力被禁用”误报成“命令服务没启动”
  （in-process sandbox 实际已在运行，文件端点正常）。现在 Android 恢复 shell
  能力：探针证实嵌入 Node 可以 spawn `/system/bin` toybox；白名单命令还会
  从 `process.env.PATH` 与 `/system/bin` 等系统目录解析，仍逐个校验最终
  二进制和父目录链归 root 且不可写。`workspace_open` 与 skills CLI 维持 501。
- **`run_shell_script` 报 `ERROR: Failed to execute command: spawn command EACCES`**：
  `command` 是 shell 内建，Android 的 PATH 里没有同名可执行文件（bionic 对
  `exec` 找不到的命令返回 `EACCES` 而不是 `ENOENT`），而桌面 macOS 的
  `/usr/bin/command` 恰好是个转调 shell 内建的脚本，所以同一段脚本在桌面上
  能跑。`sandbox-server` 现在支持 `command -v/-V NAME`（只读查询，无需确认）
  与 `command [--] NAME ARG...` 包装（执行仍走白名单/确认）；查询用固定脚本
  加位置参数交给系统 shell 内建，不拼接用户输入。其他缺失命令的报错也会
  标明 `command not found or not executable`，避免把 Android 的 `EACCES`
  误认为权限问题。
- **Android 按返回键直接退出应用**：接入 `@capacitor/app` 的 `backButton`
  监听（仅 Android 注册，Web/桌面不受影响），按层级消费返回键：工具确认
  弹窗 → 文件预览窗口 → Modal / 浮层菜单 / 移动端侧边栏 → 子视图（设置、
  角色工坊、成就页）→ 会话聊天 → 主页面（仪表盘）→ 才真正 `exitApp()`。
  欢迎引导中返回上一步，教程引导中跳过，工作区文件管理器返回上一级目录。
  没有 JS 监听器时 Capacitor 会吞掉返回键而不退出，因此必须在主页面显式调用
  `exitApp()`。
- **应用图标 / 启动图仍是 Capacitor 默认图案**：改用
  `public/tavern-harness-logo.png` 生成自适应图标前景（白底，logo 居中并
  限定在 72dp 可见区域内）、legacy / round launcher 图标以及各密度
  splash 图；同时删掉未再使用的默认 Android 机器人矢量图。这些 PNG 之前
  被根 `.gitignore` 的 `*.png` 忽略，已为 Android 图标与 splash 资源补上
  例外，确保干净工作区也能构建出带主 logo 的包。
- **冷启动先闪出 Chromium 错误页（`网页无法打开` / `net::ERR_CONNECTION_REFUSED`）**：
  Capacitor 的 `server.url` 会在 `Bridge` 创建时立刻 `loadUrl`，当时内嵌 Node
  还没 listen，WebView 先画出错误页，约 100–200 ms 后才被 `errorPath` 的引导页
  替换（慢设备上更明显）。`MainActivity.load()` 现在在 `onCreate` 返回、第一帧
  绘制前就 `stopLoading()` 并加载
  `https://localhost/android-bootstrap.html`，等 Node `/health` 就绪后由引导页
  跳到 `http://127.0.0.1:8765/`。CDP 冷启动记录里不再出现
  `chrome-error://chromewebdata/` 帧。

## 生命周期与网络安全

- `MainActivity` 在非 finishing 的 `onPause` 启动
  `RuntimeKeepAliveService`（`dataSync` 前台服务，注册低优先级通知渠道；
  Android 13+ 未主动申请通知权限，通知的可见性由系统控制），
  `onResume` 停止；从最近任务移除时会主动停止服务。它不使用 wake lock，
  也不会在被系统杀死后自行复活，只是降低短暂切到其他 App 时进程被回收的概率。
- Android 进程被杀后留下的写锁在下一次启动时清理，不再要求用户点击接管。
- `capacitor.config.ts` 的 `cleartext` 为 `false`；只有
  `127.0.0.1` / `localhost` 允许明文 HTTP。配置文件不带 Capacitor 的
  自动生成标记，`cap sync` 不会把它改回全局明文。用户配置的局域网 HTTP
  Provider 会走现有的“直连失败后回退同源 Node 代理”路径。

## 构建、版本与 CI

`package.json` 的 `version` 是 Android 版本单一来源：
`versionName` 使用它，`versionCode` 按
`major * 1_000_000 + minor * 1_000 + patch` 计算；CI 可用
`-PtavernVersionName=... -PtavernVersionCode=...` 覆盖。

`.github/workflows/android-build.yml` 在分支推送、PR 和手动触发时构建
debug APK 并上传 artifact；手动勾选 release 时会调用可复用的
`.github/workflows/android-release.yml`，用于签名构建验证。

正式 GitHub Release 统一由 `.github/workflows/desktop-release.yml` 发布：
它在 tag `vX.Y.Z` 或手动选择已有 tag 时调用 `android-release.yml`，使用
`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、
`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD` 四个仓库 secrets 构建并用
`apksigner` 校验签名 APK。APK 命名为
`Tavern-Harness-<version>-android-arm64.apk`，在生成 `SHA256SUMS.txt`
之前进入 `release-assets`，因此会随桌面安装包一起出现在 draft Release
中。只有该 Release workflow 拥有 `contents: write`，不存在并发写 Release。

Android Gradle 所需的 `@capacitor/android` 和
`@capawesome/capacitor-nodejs` 必须保持在 `devDependencies`；Electron
只收集生产依赖，且 `build.files` 额外排除了 `node_modules/**/android/build/**`。

## 收尾验证（2026-12-22）

- `npm test` 236 项通过；`npm run build`、`npm run check:package` 通过。
- JDK 21 下 `:app:assembleDebug` 成功，APK 元数据为 `versionName=1.1.0`、
  `versionCode=1001000`。用临时 keystore 验证了 `:app:assembleRelease`（R8）
  和 v2 签名校验；测试密钥和产物未留在仓库。
- API 37 `aosp_atd` arm64 模拟器：安装 debug APK → 切到后台，`dumpsys activity
  services` 显示 `RuntimeKeepAliveService` 为 `isForeground=true`、类型
  `dataSync`，同时 Node HTTP 仍返回 200；回到前台后服务自动停止。
- 同一模拟器：取得写锁 → `am force-stop` 后设备 SQLite 仍保留旧 `clientId`
  → 重启 App 后旧锁已被清理并由新进程重新持有。
- 同一模拟器：WebView 直连主机局域网 HTTP 服务失败（`TypeError: Failed to
  fetch`），走 `/api/<host:port>/...` 本地代理返回 200。受限明文没有破坏
  Provider 的代理回退路径。

## 尚未做 / 后续

- SAF 文件导入/导出（当前 Import 仍是浏览器文件选择器路径，未在 Android 上验证）。
- 真机与 16 KB 页镜像回归；API 37 模拟器上的 debug 验证不能替代它们。
- 首次版本 tag 的完整发布运行和正式 AAB 发布（签名 secrets 已配置）。
- 使用真实 Provider 的端到端聊天（本轮用 mock；未验证真实网络/流式长响应）。
- 浅色主题路径的可视截图验证（本轮是 DOM 级验证，没有可视截图）。
