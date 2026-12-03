import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PREVIEW_SANDBOX_POLICY, previewSecurityHeaders } from '../src/core/previewSecurity.ts';

const indexHtml = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');

function directivesOf(policy) {
  const map = new Map();
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean);
    if (name) map.set(name, sources);
  }
  return map;
}

test('HTML 预览附加 sandbox，图片与脚本等子资源不受影响', () => {
  for (const path of ['index.html', 'report.HTM', 'pages/demo.html']) {
    assert.deepEqual(previewSecurityHeaders(path), { 'Content-Security-Policy': PREVIEW_SANDBOX_POLICY }, path);
  }
  for (const path of ['chart.png', 'app.js', 'data.json', 'style.css']) {
    assert.deepEqual(previewSecurityHeaders(path), {}, path);
  }
});

test('sandbox 保留脚本与指针锁定，但不给同源身份', () => {
  assert.match(PREVIEW_SANDBOX_POLICY, /^sandbox\b/);
  assert.match(PREVIEW_SANDBOX_POLICY, /\ballow-scripts\b/);
  assert.match(PREVIEW_SANDBOX_POLICY, /\ballow-pointer-lock\b/);
  // 一旦允许同源，技能页面又能读 IndexedDB，这条策略就失去意义了
  assert.doesNotMatch(PREVIEW_SANDBOX_POLICY, /allow-same-origin/);
});

test('应用页面 CSP 在首个脚本之前生效', () => {
  const meta = indexHtml.search(/<meta[^>]+http-equiv="Content-Security-Policy"/i);
  assert.ok(meta >= 0, 'index.html must declare a CSP meta');
  // meta 只能约束它之后的内容，放在脚本后面等于没生效
  assert.ok(meta < indexHtml.indexOf('<script'), 'CSP meta must come before the first script');
});

test('应用页面 CSP 挡住远程脚本与远程 import()', () => {
  const match = /<meta[^>]+http-equiv="Content-Security-Policy"[^>]+content="([^"]+)"/i.exec(indexHtml);
  assert.ok(match);
  const policy = match[1];
  const directives = directivesOf(policy);

  assert.deepEqual(directives.get('default-src'), ["'self'"]);
  const scriptSrc = directives.get('script-src') ?? [];
  assert.ok(scriptSrc.includes("'self'"), policy);
  assert.ok(scriptSrc.includes('blob:'), 'skill workers are loaded from blob URLs');
  for (const source of scriptSrc) {
    assert.ok(!/^(https?:|\*|data:)/.test(source), `script-src must not allow remote sources: ${source}`);
  }
  // Worker 继承文档的 script-src，因此这两条同时挡住了远程模块
  assert.ok((directives.get('worker-src') ?? []).includes('blob:'));

  assert.deepEqual(directives.get('object-src'), ["'none'"]);
  assert.deepEqual(directives.get('base-uri'), ["'none'"]);
  assert.ok((directives.get('connect-src') ?? []).includes("'self'"), 'the app still talks to its own API');
  assert.ok((directives.get('img-src') ?? []).includes('data:'), 'avatars are stored as data URLs');
});
