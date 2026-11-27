import assert from 'node:assert/strict';
import { test } from 'node:test';
import { injectTavernDisplayBridge } from './src/core/displayBridgeScript.ts';

test('injects the stable Tavern API before the closing head tag', () => {
  const html = '<!doctype html><html><head><title>Choice</title></head><body></body></html>';
  const injected = injectTavernDisplayBridge(html);
  assert.match(injected, /window, 'tavern'/);
  assert.match(injected, /submitUserMessage/);
  assert.doesNotMatch(injected, /submitPlayerMessage/);
  assert.ok(injected.indexOf('data-tavern-display-bridge') < injected.indexOf('</head>'));
});

test('injects into HTML fragments and does not inject twice', () => {
  const once = injectTavernDisplayBridge('<button>Choose</button>');
  assert.match(once, /^<script data-tavern-display-bridge>/);
  assert.equal(injectTavernDisplayBridge(once), once);
});
