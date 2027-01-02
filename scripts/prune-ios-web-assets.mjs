#!/usr/bin/env node
/**
 * 清理 iOS 工程 public 目录中重复的 webDir 副本。
 *
 * 规则与 Android 相同，见 scripts/prune-android-web-assets.mjs：
 * 只保留 `nodejs/` 与 Capacitor 注入的 Cordova 桥接资源。
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pruneMobileWebAssets } from './prune-android-web-assets.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_PUBLIC_DIR = join(ROOT, 'ios/App/App/public');

export function pruneIosWebAssets(publicDir = DEFAULT_PUBLIC_DIR) {
  return pruneMobileWebAssets(publicDir, 'ios');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const { removed, removedFiles, removedBytes } = pruneIosWebAssets();
    const summary = removed.length > 0 ? removed.join(', ') : 'nothing';
    console.log(
      `[ios-prune] removed ${removedFiles} duplicate web files (${(removedBytes / 1048576).toFixed(2)} MiB): ${summary}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
