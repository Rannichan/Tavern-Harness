#!/usr/bin/env node
/**
 * 组装 Capacitor webDir 下的 `nodejs/` 项目（在 `vite build` 之后运行）。
 *
 * dist/nodejs/  ← 插件会把它复制到 Android / iOS 的 nodejs-project：
 *   index.js              mobile-node/index.js
 *   package.json          main: index.js（无 "type": "module"，入口用 require('bridge')）
 *   persistence-server.mjs / sandbox-server.mjs / voice-server.mjs
 *   server/               本地服务与技能模块（无外部 npm 依赖）
 *   web/                  dist 的前端静态文件（server.url 指向的 Node 服务直接提供）
 *
 * `npm run android:sync` / `npm run ios:sync` = vite build + 本脚本 +
 * cap sync <platform> + 清理 Capacitor 顶层重复静态资源
 * （prune-android-web-assets.mjs / prune-ios-web-assets.mjs）。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const target = join(dist, 'nodejs');
const webTarget = join(target, 'web');

if (!existsSync(join(dist, 'index.html'))) {
  console.error('[mobile-runtime] dist/index.html missing; run `vite build` first');
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
rmSync(target, { recursive: true, force: true });
mkdirSync(webTarget, { recursive: true });

for (const entry of readdirSync(dist)) {
  if (entry === 'nodejs') continue;
  cpSync(join(dist, entry), join(webTarget, entry), { recursive: true });
}

for (const file of ['persistence-server.mjs', 'sandbox-server.mjs', 'voice-server.mjs']) {
  cpSync(join(root, file), join(target, file));
}
cpSync(join(root, 'server'), join(target, 'server'), { recursive: true });
cpSync(join(root, 'mobile-node', 'index.js'), join(target, 'index.js'));

writeFileSync(
  join(target, 'package.json'),
  JSON.stringify(
    {
      name: 'tavern-harness-mobile-node',
      private: true,
      version: pkg.version,
      main: 'index.js',
    },
    null,
    2,
  ) + '\n',
);

console.log(`[mobile-runtime] staged dist/nodejs (web assets + local server, version ${pkg.version})`);
