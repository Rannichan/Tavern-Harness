/// <reference types="@capawesome/capacitor-nodejs" />

import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor Android 壳配置。
 *
 * 常规构建：webDir = dist（Vite 输出），Node 项目在 dist/nodejs。
 * 运行时探针：设置 TAVERN_CAPACITOR_WEB_DIR=android-probe/web，只装探针页面与
 * Node 探针项目；设置 TAVERN_CAPACITOR_SERVER_URL=http://127.0.0.1:8765 时测试
 * `server.url` 指向 Node 本地 HTTP 服务的路径（errorPath 先显示本地引导页）。
 */
const probeWebDir = process.env.TAVERN_CAPACITOR_WEB_DIR;
const probeServerUrl = process.env.TAVERN_CAPACITOR_SERVER_URL;

const config: CapacitorConfig = {
  appId: 'com.rannichan.tavernharness',
  appName: 'Tavern Harness',
  webDir: probeWebDir || 'dist',
  server: {
    cleartext: true,
    allowNavigation: ['127.0.0.1'],
    ...(probeServerUrl ? { url: probeServerUrl, errorPath: 'bootstrap.html' } : {}),
  },
  plugins: {
    Nodejs: {
      nodeDir: 'nodejs',
      startMode: probeServerUrl ? 'auto' : 'manual',
    },
  },
};

export default config;
