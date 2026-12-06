import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBrowserUiPreferences } from '../src/core/browserPreferences.ts';

test('shared browser preferences preserve theme mode and palette across origins', () => {
  assert.deepEqual(parseBrowserUiPreferences(JSON.stringify({
    language: 'zh-CN',
    themeMode: 'dark',
    themePalette: 'jade',
  })), {
    language: 'zh-CN',
    themeMode: 'dark',
    themePalette: 'jade',
  });
});

test('shared browser preferences sanitize invalid values', () => {
  assert.deepEqual(parseBrowserUiPreferences('{"language":"invalid","themeMode":"night","themePalette":"blue"}'), {
    language: null,
    themeMode: 'system',
    themePalette: 'amber',
  });
  assert.equal(parseBrowserUiPreferences('not-json'), null);
  assert.equal(parseBrowserUiPreferences(null), null);
});
