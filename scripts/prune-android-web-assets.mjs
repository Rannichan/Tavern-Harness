#!/usr/bin/env node
/**
 * 清理移动端 Capacitor 资源目录中重复的 webDir 副本。
 *
 * `npx cap sync android|ios` 会把整个 `dist` 复制到原生工程的 public 目录，而
 * `dist/nodejs/web` 已经包含了一份完整的 Web 资源（字体、JS、图片等）。
 * 应用运行时 WebView 加载的是本地 Node 服务提供的 `nodejs/web`，顶部那份
 * 静态资源不会被读取，只会让安装包白白多出一份完整的副本。
 *
 * 只保留 Capacitor 运行时仍然从 public 目录读取的内容：
 * - `nodejs/`：Capacitor Node.js 插件启动时解压到应用私有目录
 * - `cordova.js`、`cordova_plugins.js`、`plugins/`：Capacitor 注入的 Cordova 桥接资源
 *
 * Capacitor 自身的 `native-bridge.js`、`capacitor.config.json`、`capacitor.plugins.json`
 * 位于原生资源根目录，不在 `public/` 下，不受此脚本影响。
 *
 * 默认入口处理 Android；iOS 的 CLI 在 scripts/prune-ios-web-assets.mjs。
 */
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_PUBLIC_DIR = join(ROOT, 'android/app/src/main/assets/public');
const KEEP = new Set(['nodejs', 'cordova.js', 'cordova_plugins.js', 'plugins']);

function measure(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return { files: 1, bytes: stat.size };
  if (!stat.isDirectory()) return { files: 1, bytes: stat.size };
  let files = 0;
  let bytes = 0;
  for (const name of readdirSync(path)) {
    const child = measure(join(path, name));
    files += child.files;
    bytes += child.bytes;
  }
  return { files, bytes };
}

/**
 * 删除 `publicDir` 下除白名单外的全部内容；`nodejs/` 缺失时不做任何删除。
 * label 只影响日志与错误信息（android / ios）。
 */
export function pruneMobileWebAssets(publicDir, label = 'mobile') {
  if (!existsSync(join(publicDir, 'nodejs'))) {
    throw new Error(
      `[${label}-prune] ${join(publicDir, 'nodejs')} is missing; run build-mobile-runtime.mjs and cap sync first`,
    );
  }

  const removed = [];
  let removedFiles = 0;
  let removedBytes = 0;
  for (const name of readdirSync(publicDir)) {
    if (KEEP.has(name)) continue;
    const target = join(publicDir, name);
    const measured = measure(target);
    rmSync(target, { recursive: true, force: true });
    removed.push(name);
    removedFiles += measured.files;
    removedBytes += measured.bytes;
  }
  return { removed, removedFiles, removedBytes };
}

export function pruneAndroidWebAssets(publicDir = DEFAULT_PUBLIC_DIR) {
  return pruneMobileWebAssets(publicDir, 'android');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const { removed, removedFiles, removedBytes } = pruneAndroidWebAssets();
    const summary = removed.length > 0 ? removed.join(', ') : 'nothing';
    console.log(
      `[android-prune] removed ${removedFiles} duplicate web files (${(removedBytes / 1048576).toFixed(2)} MiB): ${summary}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
