#!/usr/bin/env node
// bin/cli.js — npx tavern-harness 一键启动，默认自动打开浏览器
// 用法：
//   tavern-harness             启动并按实际端口自动打开浏览器，默认允许局域网访问
//   tavern-harness --no-open   只启动，不打开浏览器
//   tavern-harness --port 5273 指定端口（5173 被占用时自动顺延，
//                              会打开顺延后的实际端口）
//   tavern-harness --host 127.0.0.1 仅监听本机
//   tavern-harness --workspace /path  指定生成技能文件工作区
//   tavern-harness --version   输出当前 npm 包版本
//
// Requires Node.js 22.5+ because server-side data is stored with node:sqlite.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { startLocalServer } from '../server/local-server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');              // 包根目录
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// ---- 解析命令行参数 ----
const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  console.log(pkg.version);
  process.exit(0);
} else {
  await startServer(args);
}

function openInBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const commandArgs = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, commandArgs, { stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', () => { /* 打不开浏览器不影响服务本身 */ });
    child.unref();
  } catch {
    /* ignore */
  }
}

async function startServer(args) {
  process.env.TAVERN_HARNESS_PROJECT_DIR ||= process.cwd();
  let open = true; // 默认自动打开浏览器
  let port;
  let host = '0.0.0.0';
  let workspace;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--no-open') open = false;
    else if (a === '--open') open = true;
    else if (a === '--port') port = Number(args[++i]);
    else if (a.startsWith('--port=')) port = Number(a.slice('--port='.length));
    else if (a === '--host') host = args[++i];
    else if (a.startsWith('--host=')) host = args.slice('--host='.length);
    else if (a === '--workspace') workspace = args[++i];
    else if (a.startsWith('--workspace=')) workspace = a.slice('--workspace='.length);
  }
  if (workspace) process.env.TAVERN_HARNESS_WORKSPACE = workspace;

  if (!existsSync(join(root, 'dist', 'index.html'))) {
    console.error('未找到前端构建产物 dist/index.html。请先在项目目录运行 npm run build，或使用 npm run dev 开发模式。');
    process.exit(1);
  }

  const options = { root, host };
  if (Number.isInteger(port) && port > 0 && port < 65536) options.port = port;
  try {
    const server = await startLocalServer(options);
    server.localUrls.forEach((url) => console.log(`  ➜  Local:   ${url}`));
    server.networkUrls.forEach((url) => console.log(`  ➜  Network: ${url}`));
    console.log(`\nTavern Harness v${pkg.version} 已启动，浏览器应已自动打开（未打开可手动访问上面 Local 地址）。按 Ctrl+C 停止。`);
    if (open) openInBrowser(server.localUrls[0]);

    const shutdown = async () => {
      await server.close();
      process.exit(0);
    };
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
  } catch (err) {
    console.error('启动失败:', err);
    process.exit(1);
  }
}
