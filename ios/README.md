# Tavern Harness iOS

iOS 版复用现有的 Web 前端与内嵌 Node 服务：Capacitor 负责 WebView / 原生壳，
`@capawesome/capacitor-nodejs` 在 App 进程内运行 `dist/nodejs`（Node.js for Mobile Apps）。

## 环境要求

- macOS，并安装 **Xcode**（能构建 iOS 16+；Capacitor 9 需要较新的 Xcode）
- Apple ID / Apple Developer Team（用于签名）
- 不使用 CocoaPods；`@capawesome/capacitor-nodejs` 只支持 Swift Package Manager

首次安装依赖后确认 iOS 的 Node runtime 已下载（`npm install` 的 postinstall 会做；被跳过时手动执行）：

```bash
node node_modules/@capawesome/capacitor-nodejs/scripts/postinstall.js
```

它会下载 `ios/libnode/NodeMobile.xcframework` 并校验 SHA-256。iOS 模拟器只有
arm64 切片，因此模拟器需要 Apple Silicon Mac；**shell 相关限制只会在真机复现**。

## 开发与同步

```bash
npm run ios:sync   # vite build + 组装 dist/nodejs + cap sync ios + 清理重复静态资源
npx cap open ios   # 在 Xcode 中打开工程
```

命令行验证编译（不需要签名）：

```bash
# 模拟器：NodeMobile 只带 arm64 模拟器切片，因此工程已排除 x86_64
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath tmp/ios-derived \
  CODE_SIGNING_ALLOWED=NO build

# 真机架构
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination 'generic/platform=iOS' -derivedDataPath tmp/ios-derived \
  CODE_SIGNING_ALLOWED=NO build
```

如果 `xcode-select -p` 仍指向 `/Library/Developer/CommandLineTools`，可以先执行
`sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`，或在命令前设置
`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`。

- `mobile-node/index.js` 是 Node 运行时入口，Android / iOS 共用；iOS 会向本地服务传入
  `platform: 'ios'`。
- `dist/nodejs/web` 是 WebView 实际加载的前端；`ios/App/App/public` 下的同名副本会被
  `prune-ios-web-assets.mjs` 删除，只保留 `nodejs/` 与 Capacitor 的 Cordova 桥接文件。
- `ios/App/App/public`、`ios/App/App/capacitor.config.json` 和 `ios/App/CapApp-SPM/Package.swift`
  均由同步脚本生成，不要手工修改。
- App 图标与启动图来自 [public/tavern-harness-logo.png](../public/tavern-harness-logo.png)；
  更换品牌图时需要重新生成 `AppIcon.appiconset`（1024×1024，不能带 alpha）与
  `Splash.imageset`（2732×2732）。

## 首次真机运行

1. `npm run ios:sync`
2. 在 Xcode → Settings → Accounts 登录 Apple ID（还没有证书时 Xcode 会为 Personal Team 自动生成）。
3. `npx cap open ios`，在 Xcode 中选择 **App** target → Signing & Capabilities → 选择 Team。
4. 如果 `com.rannichan.tavernharness` 已被占用或不属于你的 Team，改成自己的 Bundle ID。
5. iPhone / iPad 上打开 **设置 → 隐私与安全性 → 开发者模式**，连接并信任这台 Mac。
6. 选择 iPhone / iPad 真机并 Run。免费 Apple ID 的签名 7 天后失效；长期使用建议加入
   Apple Developer Program 后使用 TestFlight 或 Ad Hoc 分发。

没有 Xcode 的机器无法完成编译、签名和安装；也可以增加 macOS CI workflow 做归档。

## 启动流程

1. Capacitor 创建桥接，Node 插件加载时启动内嵌 Node 服务（`server.url` 指向
   `http://127.0.0.1:8765`）。
2. Node 可能还没监听，首次 WebView 加载会失败；[CapacitorView.swift](App/App/CapacitorView.swift)
   用启动图盖住它，并轮询 `/health`。
3. 只要本地端口有 HTTP 响应，就重新 `loadWebView()`；页面 `load` 后注入的启动脚本通知原生层
   撤掉启动图。30 秒仍未就绪时显示重试界面。
4. Info.plist 通过 `NSAllowsLocalNetworking` 放行本机/局域网 HTTP，并声明
   `NSLocalNetworkUsageDescription`（连接局域网模型服务时使用）。

## iOS 能力边界

| 能力 | iOS |
| --- | --- |
| 会话工作区文件读写、Skill 挂载 | 可用（Node `fs`） |
| 生成式 JavaScript 工具（Web Worker） | 可用 |
| 模板 / `http_get` 工具 | 可用 |
| shell / `run_shell_script` / 自定义 shell 工具 | **不可用**：iOS 真机不允许 App 创建子进程 |
| skills CLI / `npx` 安装 Skill | **不可用** |
| 系统文件管理器打开工作区（`workspace_open`） | **不可用** |
| 导出 JSON / 原始日志 / 下载工作区文件 | 原生写入缓存后弹系统分享面板，可「存储到文件」或隔空投送 |
| App 内「检查更新」 | iOS 上隐藏；后续接入 TestFlight / App Store 更新提示 |
| Android 原生自更新 / 前台保活服务 | 不存在对应实现 |

`mobile-node` 在 iOS 上传入 `platform: 'ios'`；`sandbox-server.mjs` 会关闭 `shell` 与
`workspaceOpen`，`persistence-server.mjs` 关闭 `skillsCli` 并在进程重启时清理遗留写锁。
模型侧也不会收到 shell 型工具（内置、自定义与 Skill 工具均按执行类型过滤）。

### 已知限制（持续补齐）

- App 进入后台后进程会被挂起，Node 与 Agent 回合随之暂停；iOS 没有 Android 前台服务那样的
  长期后台执行能力。生成期间会用 `KeepAwake` 阻止自动锁屏，并在输入框上方提示保持前台；
  如果 App 被系统终止，重新打开时会再次经过启动等待流程。
- 导出统一经过 `saveTextFile` / `saveUrlFileOnIos`：写入 App 缓存目录后弹系统分享面板，
  完成或取消后删除缓存副本；非 iOS 平台仍走浏览器下载或 File System Access API。
- 存储统计没有 iOS 原生插件，界面会退回 Web 侧统计。
- App Store 分发前需要确认 AGPL-3.0 与 Apple 分发条款的兼容性，以及 App Review 2.5.2
  对本地执行代码的限制。
