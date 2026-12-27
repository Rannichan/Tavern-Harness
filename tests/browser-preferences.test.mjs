import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBrowserUiPreferences } from '../src/core/browserPreferences.ts';

test('shared browser preferences preserve theme and appearance preferences across origins', () => {
  assert.deepEqual(parseBrowserUiPreferences(JSON.stringify({
    language: 'zh-CN',
    themeMode: 'dark',
    themePalette: 'jade',
    atmosphereEffect: 'snow',
    chatFont: 'kaiti',
  })), {
    language: 'zh-CN',
    themeMode: 'dark',
    themePalette: 'jade',
    atmosphereEffect: 'snow',
    chatFont: 'kaiti',
  });
});

test('shared browser preferences preserve the modern palette', () => {
  assert.equal(
    parseBrowserUiPreferences('{"themeMode":"dark","themePalette":"modern"}')?.themePalette,
    'modern',
  );
});

test('older preferences default the atmosphere effect to off and the chat font to the current font', () => {
  assert.deepEqual(parseBrowserUiPreferences('{"themeMode":"light","themePalette":"rose"}'), {
    language: null,
    themeMode: 'light',
    themePalette: 'rose',
    atmosphereEffect: 'off',
    chatFont: 'default',
  });
});

test('the removed standalone Heiti choice folds into the default black-body font', () => {
  assert.equal(parseBrowserUiPreferences('{"chatFont":"heiti"}')?.chatFont, 'default');
});

test('shared browser preferences sanitize invalid values', () => {
  assert.deepEqual(parseBrowserUiPreferences('{"language":"invalid","themeMode":"night","themePalette":"blue","atmosphereEffect":"rain","chatFont":"comic-sans"}'), {
    language: null,
    themeMode: 'system',
    themePalette: 'amber',
    atmosphereEffect: 'off',
    chatFont: 'default',
  });
  assert.equal(parseBrowserUiPreferences('not-json'), null);
  assert.equal(parseBrowserUiPreferences(null), null);
});
