# 本地服务的 in-process 运行模式（第 3 步）

Android 运行时不允许（也不能）为 persistence / sandbox 再 spawn 一个 Node 进程：
`@capawesome/capacitor-nodejs` 每个 app launch 只启动一次，PATH 里也没有 `node`。
`server/local-service` 因此支持两种运行方式：

| 运行方式 | 用途 | 行为 |
| --- | --- | --- |
| `'child-process'`（默认） | CLI、Electron、Vite dev / preview | 和以前一样，首次请求时 spawn `persistence-server.mjs` / `sandbox-server.mjs` |
| `'in-process'` | Android（以及普通 Node 上的测试） | 在同一个 Node 进程里 import 并 `listen` 两个服务 |

## API

```js
import { startLocalServer } from './server/local-server.mjs';

const started = await startLocalServer({
  root: appRoot,            // 含 persistence-server.mjs / sandbox-server.mjs / server/ 的目录
  host: '127.0.0.1',
  port: 8765,
  runtime: 'in-process',
  platform: 'android',      // 默认 process.platform；Android 上一般不用显式传
  serveDir: join(appRoot, 'web'), // 由 Node 提供 dist 静态文件（server.url 方案）
});
```

`createLocalService()` 也接受 `runtime` 与 `platform`；两个 proxy 同样接受。
`platform` 只影响能力闸门，普通 Node 测试可传 `'android'` 来模拟 Android。

`persistence-server.mjs` / `sandbox-server.mjs` 不再只有 “直接运行” 一种入口：

```js
const { startPersistenceServer } = await import('./persistence-server.mjs');
const service = await startPersistenceServer({
  port: 0,                 // 0 = 让系统分配端口
  serviceToken: '…',
  env: { ...process.env, TAVERN_HARNESS_DATA_DIR: '/data/...' },
});
// service.port, service.close()
```

两者都保留 `node persistence-server.mjs [port]` /
`node sandbox-server.mjs [port]` 的直接运行方式（内部走同一个 start 函数）。

## 生命周期与 close 语义

- `startLocalServer().close()` 与以前一致：可重复调用，返回同一个 Promise；
  关闭本地 HTTP server、API 边界、in-process 服务（或 child-process 子进程）。
- in-process 服务的 `close()`：清掉持久化写锁、关闭 `DatabaseSync`、
  `server.close()` + `closeAllConnections()`；sandbox 另外清理它的临时
  env 目录与待确认票据。
- in-process 端口用 `0` 由系统分配，token 每个 proxy 实例随机生成，不会写
  `.sandbox-port` 锁文件，也不会复用外部已启动的 sandbox。
- **Android 上不要把 `close()` 当成 “可以重启 Node”**：插件只允许每个 app
  launch 一个 Node 实例，也没有 stop/restart API。`close()` 只是同一个 Node
  进程里停掉 HTTP/数据库句柄；要 “重新开始” 需要在 JS 层重新创建
  `startLocalServer({ runtime: 'in-process' })`。数据库里的写锁会像桌面端
  一样在 close 时清除。
- Vite dev 的 watcher 仍会在源码变化时 `stop()` 子进程，默认运行时不变。

## Android 能力闸门（`platform === 'android'`）

探针实测嵌入 Node 的 `child_process` 可以 spawn Android 自带的
`/system/bin` toybox（见 [android-runtime-spike.md](android-runtime-spike.md) §5），
所以 `POST /api-v2/exec` 在 Android 上保持可用，命令仍按沙箱的
白名单 / 确认票据 / 路径校验执行。`platform` 为 `'android'` 时只有依赖
桌面文件管理器或 `npx` 的能力明确返回 HTTP 501 JSON：

| 接口 | 结果 | code |
| --- | --- | --- |
| `POST /api-v2/workspace_open` | 501 | `workspace_open_unavailable` |
| `POST /api-v3/skills/install-cli` | 501 | `skills_cli_unavailable` |
| `POST /api-v3/skills/remove`（仅 `sourceType === 'standard'` 且需 CLI 的分支） | 501 | `skills_cli_unavailable` |

文件读写/列表/预览、session 目录、skill mount/unmount、SQLite 记录、锁、
Provider 设置、`/api-v2/exec` 等能力保持可用。
`startSandboxServer({ capabilities: { shell: false } })` 仍可显式关闭 shell。

Android 上没有桌面端的 `/bin`、`/usr/bin`：白名单命令还会从
`process.env.PATH` 以及 `/system/bin`、`/system/xbin`、`/vendor/bin` 等
系统目录里解析（toybox applet 是 `/system/bin/echo -> toybox` 这样的符号
链接，解析时保留 applet 路径）。每个候选可执行文件仍要通过
`resolveTrustedCommand` 的校验：最终二进制属于 root、没有组/其他用户写
权限，且父目录链都归 root 所有；App 可写目录里的同名命令不会被当作白名单
命令。其他命令照旧需要用户确认。

`platform` 不是安全边界：它只是一个功能开关；Android 入口仍应传
`runtime: 'in-process'`，并在生产配置里限制 cleartext 到回环地址。

## 测试

`tests/local-service-in-process.test.mjs`（普通 Node 即可跑）：

- in-process 下持久化、沙箱文件、exec 可用；全局子进程登记表始终为空；
- `close()` 幂等、关闭本地端口；写锁清除、SQLite 记录 / 工作区文件跨重启仍在；
- `platform: 'android'` 时 shell 仍可执行（使用 root 拥有的系统命令），
  `workspace_open` 与 skills CLI 返回 501，文件/持久化仍可用；
- 启动过程中调用 close 会取消两个服务，不留下监听。

## 仍未做（第 4 步）

- 把 `dist` + `server` 组装进 Android 的 `webDir/nodejs`，在入口用 `bridge`
  启动 `startLocalServer({ runtime: 'in-process' })`；
- `server.url` + `errorPath` 引导页接入真实应用；
- cleartext 收窄、前台服务/保活、SAF、签名/CI 等。
