import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pruneAndroidWebAssets } from '../scripts/prune-android-web-assets.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const write = (path, content = '') => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const withPublicDir = (run) => {
  const dir = mkdtempSync(join(tmpdir(), 'tavern-android-assets-'));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('Android sync removes only the duplicate Capacitor web assets', () => {
  withPublicDir((dir) => {
    write(join(dir, 'nodejs/index.js'), 'node-entry');
    write(join(dir, 'nodejs/web/fonts/songti.woff2'), 'node-font');
    write(join(dir, 'fonts/songti.woff2'), 'duplicate-font');
    write(join(dir, 'assets/index.js'), 'duplicate-js');
    write(join(dir, 'index.html'), 'duplicate-html');
    write(join(dir, 'tavern-harness-logo.png'), 'duplicate-logo');
    write(join(dir, 'cordova.js'));
    write(join(dir, 'cordova_plugins.js'));
    write(join(dir, 'plugins/example.js'), 'cordova-plugin');

    const result = pruneAndroidWebAssets(dir);

    assert.deepEqual(result.removed.sort(), ['assets', 'fonts', 'index.html', 'tavern-harness-logo.png']);
    assert.equal(result.removedFiles, 4);
    assert.ok(result.removedBytes > 0);
    assert.equal(existsSync(join(dir, 'fonts')), false);
    assert.equal(existsSync(join(dir, 'assets')), false);
    assert.equal(existsSync(join(dir, 'index.html')), false);
    assert.equal(existsSync(join(dir, 'tavern-harness-logo.png')), false);
    assert.equal(readFileSync(join(dir, 'nodejs/web/fonts/songti.woff2'), 'utf8'), 'node-font');
    assert.equal(readFileSync(join(dir, 'nodejs/index.js'), 'utf8'), 'node-entry');
    assert.equal(existsSync(join(dir, 'cordova.js')), true);
    assert.equal(existsSync(join(dir, 'cordova_plugins.js')), true);
    assert.equal(readFileSync(join(dir, 'plugins/example.js'), 'utf8'), 'cordova-plugin');
  });
});

test('Android sync fails before deleting anything when the Node runtime is missing', () => {
  withPublicDir((dir) => {
    write(join(dir, 'fonts/songti.woff2'), 'duplicate-font');

    assert.throws(() => pruneAndroidWebAssets(dir), /nodejs.*missing/);
    assert.equal(existsSync(join(dir, 'fonts/songti.woff2')), true);
  });
});

test('Android sync runs the prune step after Capacitor copies webDir', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const sync = pkg.scripts['android:sync'];
  assert.match(sync, /cap sync android && node scripts\/prune-android-web-assets\.mjs$/);
  assert.ok(sync.indexOf('cap sync android') < sync.indexOf('prune-android-web-assets'));
});
