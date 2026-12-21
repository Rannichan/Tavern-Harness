import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalServiceVitePlugin } from './server/local-service/vite-plugin.mjs';

const projectRoot = dirname(fileURLToPath(import.meta.url));
process.env.TAVERN_HARNESS_PROJECT_DIR ||= process.cwd();

// 运行时版本号只在构建时从 package.json 注入，避免应用读文件或请求 npm registry
const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')) as { version: string };

export default defineConfig({
  // 本地 API / 代理 / 子进程管理都在 server/local-service 里；这里只做 Vite 适配。
  plugins: [createLocalServiceVitePlugin({ projectRoot, version: pkg.version }), react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  optimizeDeps: {
    force: true,
    include: [
      '@dnd-kit/core',
      '@dnd-kit/sortable',
      '@dnd-kit/utilities',
      'dexie',
      'dompurify',
      'katex',
      'marked',
      'react',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'react-dom',
      'react-dom/client',
      'use-sync-external-store/shim/with-selector',
      'zustand',
    ],
  },
  server: {
    port: 5173,
    open: false,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
});
