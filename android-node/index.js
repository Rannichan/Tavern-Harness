'use strict';

/**
 * Android 上的 Node 运行时入口（Capacitor Node.js 插件以 CommonJS 运行本文件）。
 *
 * 由 scripts/build-android-runtime.mjs 连同 server/ 与 web/ 一起装进
 * dist/nodejs，插件在启动时把它复制到 files/capawesome_nodejs/nodejs-project。
 * 持久数据必须写在 bridge.app.datadir() 下：项目目录会在 APK 更新时被覆盖。
 */

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, channel } = require('bridge');

const root = __dirname;
const dataRoot = app.datadir();
const stateDir = path.join(dataRoot, 'tavern-harness');
const workspaceDir = path.join(dataRoot, 'tavern-harness-workspace');
const runtimeDir = path.join(dataRoot, 'tavern-harness-runtime');
const homeDir = path.join(dataRoot, 'home');

for (const dir of [stateDir, workspaceDir, runtimeDir, homeDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

// 这些必须在 import server 代码之前设置：服务与技能扫描都从 process.env 读取。
process.env.TAVERN_HARNESS_DATA_DIR = stateDir;
process.env.TAVERN_HARNESS_PROJECT_DIR = stateDir;
process.env.TAVERN_HARNESS_WORKSPACE = workspaceDir;
process.env.TAVERN_HARNESS_RUNTIME_DIR = runtimeDir;
// 存储分析需要覆盖 files/ 下的 Node 项目、工作区、运行时与 HOME。
process.env.TAVERN_HARNESS_APP_DATA_ROOT = dataRoot;
process.env.HOME ||= homeDir;

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const { startLocalServer } = await import(
    pathToFileURL(path.join(root, 'server', 'local-server.mjs')).href
  );
  const started = await startLocalServer({
    root,
    host: '127.0.0.1',
    port: 8765,
    strictPort: true,
    serveDir: path.join(root, 'web'),
    runtime: 'in-process',
    platform: 'android',
    version: pkg.version,
  });
  console.log(`[tavern-android] local service ready at ${started.url}`);
  // 原生启动图通过 /health 探活；这里发个事件便于调试。
  try {
    channel.post('tavern:ready', { url: started.url });
  } catch {
    /* bridge 事件不是必需的 */
  }
}

main().catch((error) => {
  const message = error && error.stack ? error.stack : String(error);
  console.error(`[tavern-android] startup failed: ${message}`);
  try {
    channel.post('tavern:startup-error', { message: String((error && error.message) || error) });
  } catch {
    /* ignore */
  }
});
