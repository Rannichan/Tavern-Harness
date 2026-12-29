import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_BROWSER_UI_PREFERENCES, parseBrowserUiPreferences } from '../src/core/browserPreferences.ts';

test('default preferences use the modern palette and Songti chat font', () => {
  assert.equal(DEFAULT_BROWSER_UI_PREFERENCES.themePalette, 'modern');
  assert.equal(DEFAULT_BROWSER_UI_PREFERENCES.chatFont, 'songti');
});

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

test('older preferences default the atmosphere effect to off and the chat font to Songti', () => {
  assert.deepEqual(parseBrowserUiPreferences('{"themeMode":"light","themePalette":"rose"}'), {
    language: null,
    themeMode: 'light',
    themePalette: 'rose',
    atmosphereEffect: 'off',
    chatFont: 'songti',
  });
});

test('the removed standalone Heiti choice folds into the default black-body font', () => {
  assert.equal(parseBrowserUiPreferences('{"chatFont":"heiti"}')?.chatFont, 'default');
});

test('shared browser preferences sanitize invalid values', () => {
  assert.deepEqual(parseBrowserUiPreferences('{"language":"invalid","themeMode":"night","themePalette":"blue","atmosphereEffect":"rain","chatFont":"comic-sans"}'), {
    language: null,
    themeMode: 'system',
    themePalette: 'modern',
    atmosphereEffect: 'off',
    chatFont: 'songti',
  });
  assert.equal(parseBrowserUiPreferences('not-json'), null);
  assert.equal(parseBrowserUiPreferences(null), null);
});
