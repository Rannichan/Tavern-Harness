import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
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
