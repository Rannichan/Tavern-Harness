#!/usr/bin/env node
/**
 * 兼容旧路径的转发脚本。
 *
 * Android 与 iOS 现在共用 scripts/build-mobile-runtime.mjs 组装 dist/nodejs。
 */
import './build-mobile-runtime.mjs';
