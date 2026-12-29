import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

test('runtime imports are included in both npm and desktop package whitelists', () => {
  const result = spawnSync(process.execPath, [join(root, 'scripts/check-package-files.mjs')], {
    cwd: root,
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /npm 发布内容校验通过/);
  assert.match(result.stdout, /桌面端打包内容校验通过/);
});

test('Electron 主进程引用的窗口图标包含在桌面打包白名单内', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const mainSource = readFileSync(join(root, 'electron/main.mjs'), 'utf8');
  const match = mainSource.match(/icon:\s*join\(root,\s*'([^']+)',\s*'([^']+)'\)/);
  assert.ok(match, 'Electron 主进程应显式指定窗口图标');

  const iconPath = `${match[1]}/${match[2]}`;
  const files = pkg.build?.files ?? [];
  const included = files.some((entry) => {
    const clean = entry.replace(/^\.\//, '').replace(/\/$/, '');
    if (!clean || clean.startsWith('!')) return false;
    if (clean.includes('*')) return iconPath.startsWith(clean.split('*')[0]);
    return iconPath === clean || iconPath.startsWith(`${clean}/`);
  });
  assert.equal(included, true, `${iconPath} 不在 electron-builder 的 build.files 中`);
});
