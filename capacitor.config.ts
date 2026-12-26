/// <reference types="@capawesome/capacitor-nodejs" />

import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor Android 壳配置。
 *
 * `npm run android:sync` 先用 vite build + 组装 dist/nodejs，插件以 auto 启动
 * Node；WebView 初始加载 server.url，失败时显示 errorPath（本地 origin 的
 * android-bootstrap.html），等 Node 的 /health 就绪后跳转到 Node 提供的同一份
 * dist 与 /api*。
 */
const config: CapacitorConfig = {
  appId: 'com.rannichan.tavernharness',
  appName: 'Tavern Harness',
  webDir: 'dist',
  server: {
    // 只允许 127.0.0.1 / localhost 走明文（见 network_security_config.xml）。
    // 用户配置的局域网 HTTP Provider 会由本地 Node 代理转发，不需要放开全局明文。
    cleartext: false,
    allowNavigation: ['127.0.0.1'],
    url: 'http://127.0.0.1:8765',
    errorPath: 'android-bootstrap.html',
  },
  plugins: {
    Nodejs: {
      nodeDir: 'nodejs',
      startMode: 'auto',
    },
  },
};

export default config;
