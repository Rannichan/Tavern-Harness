import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASE_SCROLLBAR_LAYER, resolveScrollbarLayer } from '../src/core/autoHideScrollbars.ts';

test('background scrollbars sit above the app while no overlay is open', () => {
  assert.equal(
    resolveScrollbarLayer({ floatingZIndex: null, coveringZIndex: null, insideCovering: false }),
    BASE_SCROLLBAR_LAYER,
  );
});

test('background scrollbars disappear under a full-screen overlay instead of floating over the blur', () => {
  assert.equal(
    resolveScrollbarLayer({ floatingZIndex: null, coveringZIndex: 901, insideCovering: false }),
    null,
  );
});

test('scrollbars inside an overlay draw just above it', () => {
  assert.equal(
    resolveScrollbarLayer({ floatingZIndex: null, coveringZIndex: 901, insideCovering: true }),
    902,
  );
  assert.equal(
    resolveScrollbarLayer({ floatingZIndex: null, coveringZIndex: 1400, insideCovering: true }),
    1401,
  );
});

test('floating windows keep their own scrollbars above themselves, even with an overlay open', () => {
  assert.equal(
    resolveScrollbarLayer({ floatingZIndex: 950, coveringZIndex: 901, insideCovering: false }),
    951,
  );
});
