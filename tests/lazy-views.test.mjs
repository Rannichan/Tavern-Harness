import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { shouldMountLazyView } from '../src/core/lazyViews.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

test('当前激活的懒加载视图在访问记录写入前就渲染', () => {
  // 回归：切换首帧时 effect 还没把 activeView 写入 mountedViews。
  assert.equal(shouldMountLazyView('settings', 'settings', ['chat']), true);
  assert.equal(shouldMountLazyView('stats', 'stats', []), true);
});

test('切走后保留已访问视图，未访问的视图不提前挂载', () => {
  assert.equal(shouldMountLazyView('characters', 'settings', ['chat', 'characters']), true);
  assert.equal(shouldMountLazyView('characters', 'chat', ['chat', 'settings']), false);
});

test('App 保留三个懒加载入口，并立即挂载当前视图、使用非空占位', () => {
  for (const component of ['CharactersView', 'SettingsView', 'StatsView']) {
    assert.match(
      appSource,
      new RegExp(`const ${component} = lazy\\(\\(\\) => import\\('\\./components/${component}'\\)`),
      `${component} 必须继续使用动态 import`,
    );
    assert.doesNotMatch(
      appSource,
      new RegExp(`from\\s+['"]\\./components/${component}['"]`),
      `${component} 不能退回静态导入`,
    );
  }
  for (const view of ['characters', 'settings', 'stats']) {
    assert.match(appSource, new RegExp(`shouldMountLazyView\\('${view}', activeView, mountedViews\\)`));
  }
  assert.match(appSource, /<Suspense fallback=\{<ViewLoading label=\{t\('init\.loading'\)\} \/>\}>/);
  assert.doesNotMatch(appSource, /<Suspense fallback=\{null\}>/);
});

test('懒加载占位渲染 spinner，而不是空节点', async () => {
  const vite = await createServer({
    root,
    configFile: false,
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    esbuild: { jsx: 'automatic' },
  });
  try {
    const { ViewLoading } = await vite.ssrLoadModule('/src/components/ViewLoading.tsx');
    const html = renderToStaticMarkup(createElement(ViewLoading, { label: 'Loading' }));
    assert.match(html, /class="view-loading"/);
    assert.match(html, /class="spinner"/);
    assert.match(html, /role="status"/);
    assert.match(html, /aria-label="Loading"/);
  } finally {
    await vite.close();
  }
});
