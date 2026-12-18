#!/usr/bin/env node
// bin/cli.js — npx tavern-harness 一键启动，默认自动打开浏览器
// 用法：
//   tavern-harness             启动并按实际端口自动打开浏览器，默认允许局域网访问
//   tavern-harness --no-open   只启动，不打开浏览器
//   tavern-harness --port 5273 指定端口（5173 被占用时 vite 会自动顺延，
//                              会打开顺延后的实际端口）
//   tavern-harness --host 127.0.0.1 仅监听本机
//   tavern-harness --workspace /path  指定生成技能文件工作区
//   tavern-harness --version   输出当前 npm 包版本
//
// Requires Node.js 22.5+ because server-side data is stored with node:sqlite.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';
import { parseSkillCliArgs, runSkillCli } from './skill-cli.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');              // 包根目录
const configFile = join(root, 'vite.config.ts'); // 复用现有配置（cors 代理 / sandbox 懒启动都在里面）
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// ---- 解析命令行参数 ----
const args = process.argv.slice(2);
let skillCli;
try {
  skillCli = parseSkillCliArgs(args);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
if (skillCli) {
  try {
    process.exitCode = await runSkillCli(skillCli);
  } catch (error) {
    console.error(`Skill command failed: ${error.message}`);
    process.exitCode = 1;
  }
} else if (args.includes('--version') || args.includes('-v')) {
  console.log(pkg.version);
  process.exit(0);
} else {
  await startServer(args);
}

async function startServer(args) {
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
  else if (a.startsWith('--host=')) host = a.slice('--host='.length);
  else if (a === '--workspace') workspace = args[++i];
  else if (a.startsWith('--workspace=')) workspace = a.slice('--workspace='.length);
}
const serverOptions = { open };
if (Number.isInteger(port) && port > 0 && port < 65536) serverOptions.port = port;
if (host) serverOptions.host = host;
if (workspace) process.env.TAVERN_HARNESS_WORKSPACE = workspace;

try {
  // inlineConfig 与 vite.config.ts 合并（inline 优先），open 会覆盖配置文件里的 open:false
  const server = await createServer({
    root,
    configFile,
    server: serverOptions,
  });
  await server.listen();
  server.printUrls();
  console.log(`\nTavern Harness v${pkg.version} 已启动，浏览器应已自动打开（未打开可手动访问上面 Local 地址）。按 Ctrl+C 停止。`);

  process.on('SIGINT', async () => {
    await server.close();
    process.exit(0);
  });
} catch (err) {
  console.error('启动失败:', err);
  process.exit(1);
}
}