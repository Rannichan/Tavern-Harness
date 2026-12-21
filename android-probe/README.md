# Android 运行时探针（第 2 步）

Capacitor Android + `@capawesome/capacitor-nodejs` 的最小可行性探针。
结论与完整数据见 [docs/android-runtime-spike.md](../docs/android-runtime-spike.md)。

- `web/index.html`：Capacitor 本地 origin（`https://localhost`）下的探针页，
  手动调用 `Nodejs.start()` 并测试跨 origin fetch。
- `web/bootstrap.html`：`server.url` 模式下的 `errorPath` 引导页，等 Node
  就绪后跳转到 `http://127.0.0.1:8765/`。
- `web/nodejs/`：Node 项目（`require('bridge')`），检查 `node:sqlite`、
  `fs`、`app.datadir()`、环境变量与 `child_process`，并监听 127.0.0.1:8765。

报告落在 `app.datadir()/android-spike/report.json`（可由
`adb exec-out run-as com.rannichan.tavernharness cat files/android-spike/report.json` 读取）。

复现：

```bash
TAVERN_CAPACITOR_WEB_DIR=android-probe/web npx cap sync android
(cd android && ./gradlew :app:assembleDebug)

# 或者测试 server.url 方案
TAVERN_CAPACITOR_WEB_DIR=android-probe/web \
TAVERN_CAPACITOR_SERVER_URL=http://127.0.0.1:8765 \
  npx cap sync android
```

`capacitor.config.ts` 里 `TAVERN_CAPACITOR_WEB_DIR` 与
`TAVERN_CAPACITOR_SERVER_URL` 只用于这两个探针形态；默认 webDir 仍然是
`dist`。探针不是正式 Android MVP 的入口。
