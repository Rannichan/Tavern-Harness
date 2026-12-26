# Android 运行时探针（第 2 步）

- 日期：2026-12-22
- 分支：`feat/android-capacitor`（基线 `main` @ `fad59f3`）
- 结论：**GO**（带条件，见文末）

目标是回答一个问题：**用 Capacitor Android + `@capawesome/capacitor-nodejs`
嵌入的 Node 24.5.0，能不能承载 Tavern Harness 的本地服务（尤其是
`node:sqlite` 的 `DatabaseSync`）？** 本文件只记录探针的方法和结果，不包含
业务 UI。探针源码在 [`android-probe/`](../android-probe/)。

## 结论摘要

| 问题 | 结果 |
| --- | --- |
| `node:sqlite` / `DatabaseSync` 可用吗？ | ✅ 可用。`process.versions.sqlite = 3.50.3`，建表、写入、查询、关闭均成功 |
| SQLite 跨重启保存吗？ | ✅ force-stop 后重新 launch，行数从 1 变 2，再变 3、4 |
| `fs` / `app.datadir()` / 环境变量 | ✅ 都可写可读；`datadir` 为应用 `filesDir`；`Nodejs.start({env})` 的变量在 Node 里可见 |
| WebView 怎么访问 Node HTTP？ | ✅ 推荐 `server.url = http://127.0.0.1:8765` + `server.errorPath` 引导页；同源 GET/POST 通过现有 `createApiBoundary` |
| 只打 `arm64-v8a` 的 APK | debug 123.4 MiB / release 119.8 MiB（`libnode.so` 未压缩约 123 MB，占绝大部分）；3 ABI debug 为 361 MB |
| 启动耗时 | 系统预热后的 force-stop 冷启 `am start -W TotalTime` ≈ 1.2–1.3 s；Node 脚本入口到 HTTP listen ≈ 0.1–0.6 s；首次安装后首次启动 ≈ 3.8 s |
| `child_process` | 文档说“不支持”，但 API 37 ATD（userdebug）实测 `/system/bin/sh` 可 `execSync`/`spawnSync`；**PATH 里没有 `node`/`npx`**，`npx --version` 失败。仍不应依赖 |

## 版本与环境

| 项 | 值 |
| --- | --- |
| Capacitor | `@capacitor/core` / `cli` / `android` **9.2.0** |
| Node 插件 | `@capawesome/capacitor-nodejs` **0.4.0**（官方兼容表 0.4.x ↔ Capacitor ≥9） |
| 内嵌 Node | **v24.5.0**（capawesome/nodejs-mobile fork `24.5.0-capawesome.1`），V8 13.6.233.10-node.22 |
| 内嵌 SQLite | 3.50.3（`process.versions.sqlite`） |
| Android | compileSdk / targetSdk **37**，minSdk **26** |
| AGP / Gradle | 9.4.1 / 9.8.2 |
| NDK / CMake | 28.2.13676358 / 3.22.1 |
| 测试设备 | Android 模拟器 `android-37.0 aosp_atd arm64-v8a`（API 37，userdebug，Pixel 10 Pro 配置，**4 KB 页**，WebView Chrome 145） |

模拟器用 `aosp_atd` 镜像：Play Store 的 `google_apis_playstore_ps16k` 镜像在
无窗口环境下无法通过 ADB 授权（`adb devices` 一直是 `unauthorized`，
`-skip-adb-auth` 无效），所以 16 KB 页大小的**运行时**验证没做成，只做了静态
对齐校验（见「APK 体积与启动」）。

## 探针怎么跑

`android-probe/web/` 是一个独立的 Capacitor webDir：

- `index.html`：默认 Capacitor 本地 origin（`https://localhost`）的探针页。
  `startMode: manual`，页面调用 `Nodejs.start({ env, args })`；
- `bootstrap.html`：`server.url` 模式下 `errorPath` 使用的引导页；
- `nodejs/index.js`：Node 入口，`require('bridge')`，做 SQLite / fs / env /
  `child_process` 检查，监听 `127.0.0.1:8765`，并接收 WebView 通过 bridge
  或 HTTP 回传的报告；
- `nodejs/served.html`：由 Node 的 HTTP 服务提供的同源页面。

报告写在 `app.datadir()` 下（`/data/user/0/com.rannichan.tavernharness/files/android-spike/report.json`），
同时每个阶段的摘要打到 logcat：

```bash
adb logcat -s NodejsPlugin
adb exec-out run-as com.rannichan.tavernharness cat files/android-spike/report.json
```

复现命令（SDK 路径按本机情况替换）：

```bash
# 1) 本地 origin 探针
TAVERN_CAPACITOR_WEB_DIR=android-probe/web npx cap sync android
(cd android && ./gradlew :app:assembleDebug)
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -W -n com.rannichan.tavernharness/.MainActivity

# 2) server.url 探针
TAVERN_CAPACITOR_WEB_DIR=android-probe/web \
TAVERN_CAPACITOR_SERVER_URL=http://127.0.0.1:8765 \
  npx cap sync android
(cd android && ./gradlew :app:assembleDebug)
```

`capacitor.config.ts` 只用环境变量切换这两种探针形态；常规 `webDir` 仍是
`dist`。构建本机沙箱下的 SDK/Gradle 缓存都在 `tmp/`（已 gitignore），没有
修改系统目录。

## 1. `node:sqlite` / `DatabaseSync` — ✅ 可用

实测（API 37 模拟器，force-stop 前后）：

```json
{
  "sqlite": {
    "ok": true,
    "value": {
      "available": true,
      "databaseSyncType": "function",
      "dbFile": "/data/user/0/com.rannichan.tavernharness/files/android-spike/probe.sqlite",
      "existedBeforeThisLaunch": true,
      "launchesBefore": 1,
      "launchesAfter": 2,
      "arithmetic": { "sum": 2 },
      "tables": ["launches", "sqlite_sequence"]
    }
  }
}
```

- `require('node:sqlite')` 不需要额外 flag；首次 `require` 会打印
  `ExperimentalWarning: SQLite is an experimental feature and might change at any time`。
- 也验证了 `PRAGMA journal_mode = WAL`、建表、insert、count、`db.close()` 均成功。
- 对下载的 `libnode.so` 做了静态检查（`strings`）：arm64-v8a / armeabi-v7a /
  x86_64 都包含 `node::sqlite::DatabaseSync` 等符号，与运行时结果一致。
- 结论：`persistence-server.mjs` 现有的 `DatabaseSync` 路径在 Android 上可
  直接复用，**不需要**引入 `better-sqlite3` 之类的原生 addon。

注意：这是 Node 的实验性 API（Node 24 仍是 ExperimentalWarning），后续应锁定
内嵌 Node 版本，并在 CI 的普通 Node 上做兼容测试；探针结果说明它当前可用。

## 2. WebView 访问 Node 的 HTTP 服务

### 2.1 保持 Capacitor 本地 origin（`https://localhost`）：不通

在 `https://localhost` 的探针页里 `fetch('http://127.0.0.1:8765/health')`：

- 普通 `fetch`：`TypeError: Failed to fetch`，控制台是
  `Access to fetch at 'http://127.0.0.1:8765/health' from origin 'https://localhost' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present`。
- `mode: 'no-cors'` 能发出（返回不透明响应）——说明不是混合内容拦截，而是
  CORS。
- 就算补上 CORS，现有 `createApiBoundary` 也会拒绝：用实测请求头（`Host:
  127.0.0.1:8765`、`Origin: https://localhost`、`Sec-Fetch-Site: cross-site`）
  调真实模块 `evaluateBoundary()` 返回
  `{"ok":false,"status":403,"code":"cross-site"}`。
  要保留本地 origin，就得在 JS 层重写 `/api*` 请求，并放宽 CORS 与
  Origin/Host 校验（或写原生代理插件），会削弱现有边界，不推荐。

### 2.2 `server.url` 指向 Node：✅ 可行，推荐

配置（探针用环境变量开关）：

```ts
server: {
  url: 'http://127.0.0.1:8765',
  errorPath: 'bootstrap.html', // 本地 origin 的引导页
  cleartext: true,
  allowNavigation: ['127.0.0.1'],
},
plugins: { Nodejs: { nodeDir: 'nodejs', startMode: 'auto' } },
```

启动时序：插件在 `load()` 里以 `auto` 开始启动 Node → WebView 立刻加载
`server.url`，此时 Node 通常还没 listen → `onReceivedError` 转到 `errorPath`
（`https://localhost/bootstrap.html`，Capacitor 本地 server 的页面）→
引导页等 `Nodejs.isReady()` / `probe:node-started` bridge 消息 → `location.replace`
到 `http://127.0.0.1:8765/`（带上启动时间戳参数）。实测两次
`server.url` launch 都走了这条路径（报告的 `msSinceBootstrap` 分别为 131、
248 ms）。

在 Node 提供页面的 origin 上（`http://127.0.0.1:8765`）：

- `window.Capacitor` 存在、`getPlatform() === 'android'`；
- `Nodejs` 插件可用，`isReady() -> {ready:true}`，`Nodejs.send(...)` 的 bridge
  消息成功送达 Node；
- `GET /probe` → 200；
- `POST /probe/echo`（JSON，触发 CORS 预检的请求类型）→ 200，Node 收到的头：

  ```json
  {
    "host": "127.0.0.1:8765",
    "origin": "http://127.0.0.1:8765",
    "secFetchSite": "same-origin",
    "secFetchMode": "cors"
  }
  ```

  同源，所以现有 `createApiBoundary` 不需要任何改动；用真实模块对这个请求
  验证返回 `{"ok":true}`。
- 为什么 `server.url` 的页面还能有 Capacitor 桥：Capacitor 9 会把
  `server.url` 加进 `allowedOriginRules` 并用
  `WebViewCompat.addDocumentStartJavaScript` 给该 origin 注入 bridge。这是
  「把整个 Web 应用改由 Node 服务」这条路线能落地的前提（Capacitor 插件在
  Node-served 页面上仍可用）。

**建议**：Android 端让 Node 在 `127.0.0.1` 固定端口上同时服务 `dist` 静态
文件与 `/api*`（`server/local-server.mjs` 已经具备），并采用
`server.url` + `errorPath` 引导页。这样 WebView 的 origin 就是 Node 的
origin，同源，不用改 API 边界，也不用 CORS；Node 的预置/`server` 还能
继续拒绝跨站请求。

要注意的：

- `server.cleartext: true` 会让 Capacitor CLI 把
  `network_security_config.xml` 写成全局 `cleartextTrafficPermitted="true"`。
  探针阶段可以这样，正式实现应改为只对 `127.0.0.1`（必要时 `localhost`）
  放行明文，或配置 `domain-config`。
- Node 只绑 `127.0.0.1`，不要绑 `0.0.0.0`。Android 上本机回环其他 App
  也能连接，Host/Origin 边界只防浏览器跨站与 DNS rebinding；真正鉴权仍靠
  既有 persistence/sandbox 的 service token。
- `server.url` 传统上用于 live reload / 调试。这里验证了 Capacitor 9.2.0
  的实际行为；升级 Capacitor 时需回归。如果未来版本收紧，退路是写一个小
  的原生插件把 `server.url`/本地 origin 的 `/api*` 代理到 Node。
- 引导页是必要的：不能让 WebView 在 Node listen 前就加载固定端口，否则会
  直接显示 WebView 的错误页。`errorPath` 页面能拿到 bridge（本地 origin），
  `errorPath` 只在主 frame 加载失败时生效。

## 3. `fs` / `app.datadir()` / 环境变量 / 跨重启持久化 — ✅

- `app.datadir()` = `/data/user/0/com.rannichan.tavernharness/files`（即
  `context.getFilesDir()`），存在且可写。探针在 `${datadir}/android-spike/`
  下写 `fs-probe.txt`、`launch-count.txt`、`probe.sqlite`、`report.json`。
- `fs.writeFileSync` → `readFileSync` 读回一致，`statSync`/`readdirSync` 正常。
- `TMPDIR` = `/data/user/0/com.rannichan.tavernharness/cache`（插件自动设置）。
- 通过 `Nodejs.start({ env: { TAVERN_PROBE_ENV: 'from-capacitor-start' },
  args: ['--probe-arg', 'hello'] })` 传入的环境变量与参数可见；
  `process.argv[1]` 是 `.../files/capawesome_nodejs/nodejs-project/index.js`。
  `HOME`/`PWD` 未设置，`PATH` 是 Android 的 `/product/bin:/apex/...:/system/bin:...`。
- 跨重启：force-stop 后重新 `am start`，`launch-count.txt` 1→2，
  SQLite `launches` 行数 1→2，且 `existedBeforeThisLaunch: true`；之后再启动
  到 3 和 4 行。`app.datadir()` 是持久的。
- Node 项目本身会被复制到 `files/capawesome_nodejs/nodejs-project`，**APK
  更新时会被覆盖**（`lastUpdateTime` 变化就重新复制），所以 SQLite 和用户
  数据必须放在 `datadir()` 下，不能放在项目目录。
- `process.execPath` 是 `/system/bin/app_process64`，`process.cwd()` 是 `/`。
  Starter 的启动参数/环境交由 `Nodejs.start()` 在 `manual` 模式下控制。

## 4. APK 体积、启动耗时、16 KB

`android/app/build.gradle` 的 `defaultConfig` 已加：

```gradle
ndk { abiFilters 'arm64-v8a' }
```

| 产物 | 大小 | 说明 |
| --- | --- | --- |
| debug，3 ABI（过滤前基线） | 361 MB | 仅作对比 |
| debug，arm64-v8a | **129,363,704 B（123.4 MiB）** | `libnode.so` 123,205,232 B（未压缩/Stored）+ `libc++_shared.so` 1.25 MB + `libcapacitor-nodejs.so` 0.11 MB |
| release，arm64-v8a，未签名（R8） | **125,660,819 B（119.8 MiB）** | `assembleRelease` 产物 |

`aapt2 dump badging` 显示 `native-code: 'arm64-v8a'`；与「只打 arm64」一致。
`libnode.so` 几乎等于整个 APK，压缩意义有限（它本来就是 Stored 的）。

16 KB 页：`zipalign -c -P 16 -v 4 app-debug.apk` 通过；插件的 CMake 也带了
`-Wl,-z,max-page-size=16384`。**未**在 16 KB 内核的镜像上跑起来（见版本
与环境一节的 ADB 授权问题），所以现在只有静态对齐证据，真机/16 KB 模拟器
回归列为后续验证项。

启动耗时（同一次安装、API 37 ATD 模拟器，`am start -W` 的 `TotalTime` 为
Activity 显示时间；页面内的毫秒是 `performance.now()`）：

| 场景 | `TotalTime` | 页面脚本开始 | `Nodejs.start()` 调到 resolved | plugin ready | 收到 node-started | Node 入口→listen | 进程启动→listen |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 首次安装后首次启动（local origin，manual） | 3769 ms | 660 ms | 684 → 1214 ms | 1367 ms | 1817 ms | 311 ms | 857 ms |
| force-stop 后（local origin，manual） | 1229 ms | 163 ms | 168 → 240 ms | 470 ms | 665 ms | 94 ms | 400 ms |
| `server.url`（auto，经 bootstrap） | 1280 / 1296 ms | 107 / 143 ms | — | — | bootstrap→Node 页 131 / 248 ms | 122 / 634 ms | 371 / 990 ms |

结论：系统预热后的冷启约 1.2–1.3 s；Node 从进程启动到 HTTP listen 约
0.4–1.0 s，页面需要 bootstrap/重试；首次安装后的首次启动（含从 APK 复制
Node 项目）约 3.8 s。这个量级可以接受，但也说明「一启动就依赖 Node 服务」
需要引导页。

## 5. `child_process` 影响

插件文档（Limitations）写明 **No child processes**。但在本探针的 API 37
ATD **userdebug** 模拟器上：

- `require('node:child_process')` 成功，导出 `execSync` / `spawn` 等；
- `execSync('echo probe')` → `probe`；`spawnSync('/system/bin/sh', ['-c',
  'echo spawn-ok'])` → `spawn-ok`；`id`、`uname -a`、`ls` 均可执行（应用
  uid，SELinux `untrusted_app` 域）；
- `command -v sh` → `/system/bin/sh`，`command -v ls` → `/system/bin/ls`；
  **`node` / `npx` 不在 PATH**，`npx --version` 报
  `/system/bin/sh: npx: inaccessible or not found`，退出失败。

所以不能把文档的「不支持」当作运行时一定抛错：shell 命令在这台模拟器上
是能跑的；但它是**未文档化行为**（不同系统镜像/SELinux/发行版可能不同，
release 设备未验证），且没有 node/npx，无法用它启动第二个 Node 进程。本次
结论仍按「Android 不依赖 child_process」推进，功能影响：

| 能力 | 现有实现 | Android 上的结论 |
| --- | --- | --- |
| 子进程监管（persistence/sandbox server） | `createLocalService` spawn `persistence-server.mjs`、`sandbox-server.mjs` | PATH 没有 node，且每 launch 只能一个 Node 实例 → **必须做进程内适配**（第 3 步） |
| `/api-v2/exec` shell | `sandbox-server` 执行命令 | `/system/bin` toybox 在 ATD 上可用；后续实现默认启用，并把 Android PATH / `/system/bin` 等纳入白名单命令的可信目录（仍做 root 拥有 / 不可写校验，见 android-in-process-runtime.md）。真机/release 仍未验证 |
| Skill 安装 `npx skills` | `server/skills/cliInstaller.mjs` spawn `npx` | 没有 npx/node → **不可用**，Android 禁用该入口，仅保留内置/纯 JS Skills |
| `workspace_open` | `sandbox-server` 用 `open`/`explorer` 等系统命令打开文件管理器 | Android 没有这些命令 → **禁用**，以后用 Android Intent/FileProvider 插件替代 |
| Git 可用性探测 | `spawnSync('where', ['git'])` 等 | 不适用/失败后走不可用分支即可 |
| `taskkill`（Windows 清理） | `spawnSync('taskkill.exe', ...)` | 只在 Windows 调用，Android 不触发 |

另外两个影响进程内适配的插件限制：

- **每个 app launch 只能启动一次 Node，且没有 stop/restart**。因此
  `local-service.close()` 在 Android 语义上不能“杀掉 Node 再重启”，只能
  停止 in-process 的 HTTP/定时器/DB 句柄并释放引用；同一 app 进程里无法
  通过重启 Node 来恢复（需要后续在 JS 层设计可重入的 start/stop）。
- **原生 addon 需 Android prebuild**。探针没有引入任何原生 addon；
  `node:sqlite` 是内建的，不涉及。

## 判定

**GO** —— 带上以下条件进入第 3 步（进程内模式）与第 4 步（MVP）：

1. 用 `server.url = http://127.0.0.1:<port>` + `errorPath` 引导页，让 Node
   同时服务 SPA 与 `/api*`；不要保留 `https://localhost` 再直接 fetch Node
   （CORS + 边界均不通）。
2. 在本机 Node 环境补 `runtime: 'child-process' | 'in-process'` 的进程内
   适配与测试；CLI/桌面/Vite dev 维持 child-process，Android 走 in-process。
3. Android 上用 in-process 运行时替代 spawn Node 子进程；`npx skills`、
   `workspace_open` 等继续禁用。`/api-v2/exec` 在确认 toybox 可用后默认
   启用，但只从 root 拥有的系统目录解析白名单命令，其他命令仍需确认。
4. 生产配置把 cleartext 限制到回环，固定端口只用 127.0.0.1，并保留
   persistence/sandbox 的 service token 与 API 边界。
5. 16 KB 镜像运行时、真机、后台/前后台生命周期（Node 的 pause/resume）
   留到后续验证；SQLite 是实验 API，锁定内嵌 Node 版本。

若后面发现 Android 上 `node:sqlite` 在目标设备不可用，或 `server.url` 在
目标 Capacitor 版本不可用，再回退评估（例如 Capacitor SQLite 插件），但当前
证据支持 GO。

### 残留风险

- 只在 **API 37 aosp_atd 模拟器（4 KB 页、userdebug）** 上运行过；无真机、
  无 16 KB 内核运行验证（只有 `zipalign -P 16`）。
- Play Store `ps16k` 镜像在无窗口环境无法完成 ADB 授权，未用于本探针。
- `server.url` 依赖 Capacitor 的“允许导航/注入 bridge”的实现细节，需在
  Capacitor 升级时回归。
- 约 120 MB 的 APK 体积对分发的影响需产品确认。
- `node:sqlite` 仍带 ExperimentalWarning；`child_process` 的行为与文档不一致，
  不能作为能力依赖。
