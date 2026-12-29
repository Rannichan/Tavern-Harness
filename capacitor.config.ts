/// <reference types="@capawesome/capacitor-nodejs" />

import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor Android 壳配置。
 *
 * `npm run android:sync` 先用 vite build + 组装 dist/nodejs，插件以 auto 启动
 * Node；正常启动由 MainActivity 的原生启动图等到 Node 的 /health 就绪后直接
 * 加载 server.url。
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
  },
  plugins: {
    Nodejs: {
      nodeDir: 'nodejs',
      startMode: 'auto',
    },
    SystemBars: {
      // 安全区统一由 MainActivity 处理，兼容 WebView < 140（旧版 WebView
      // 的 env(safe-area-inset-*) 始终为 0）；这里只使用插件同步系统栏图标样式。
      insetsHandling: 'disable',
    },
  },
};

export default config;
