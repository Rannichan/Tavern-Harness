import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pruneIosWebAssets } from '../scripts/prune-ios-web-assets.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const write = (path, content = '') => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const withPublicDir = (run) => {
  const dir = mkdtempSync(join(tmpdir(), 'tavern-ios-assets-'));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('iOS sync removes only the duplicate Capacitor web assets', () => {
  withPublicDir((dir) => {
    write(join(dir, 'nodejs/index.js'), 'node-entry');
    write(join(dir, 'nodejs/web/assets/index.js'), 'node-web');
    write(join(dir, 'assets/index.js'), 'duplicate-js');
    write(join(dir, 'index.html'), 'duplicate-html');
    write(join(dir, 'cordova.js'));

    const result = pruneIosWebAssets(dir);

    assert.deepEqual(result.removed.sort(), ['assets', 'index.html']);
    assert.equal(existsSync(join(dir, 'assets')), false);
    assert.equal(existsSync(join(dir, 'index.html')), false);
    assert.equal(readFileSync(join(dir, 'nodejs/index.js'), 'utf8'), 'node-entry');
    assert.equal(readFileSync(join(dir, 'cordova.js'), 'utf8'), '');
  });
});

test('iOS sync fails before deleting anything when the Node runtime is missing', () => {
  withPublicDir((dir) => {
    write(join(dir, 'index.html'), 'duplicate-html');

    assert.throws(() => pruneIosWebAssets(dir), /nodejs.*missing/);
    assert.equal(existsSync(join(dir, 'index.html')), true);
  });
});

test('iOS sync runs the prune step after Capacitor copies webDir', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const sync = pkg.scripts['ios:sync'];
  assert.match(sync, /cap sync ios && node scripts\/prune-ios-web-assets\.mjs$/);
  assert.ok(sync.indexOf('cap sync ios') < sync.indexOf('prune-ios-web-assets'));
});
