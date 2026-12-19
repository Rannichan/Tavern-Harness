import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldSuppressImeEnter } from '../src/core/ime.ts';

const idle = { composing: false, justEnded: false };

test('suppresses Enter while an IME composition is active', () => {
  assert.equal(shouldSuppressImeEnter({ key: 'Enter', isComposing: true }, idle), true);
  assert.equal(shouldSuppressImeEnter({ key: 'Enter', isComposing: false }, { composing: true, justEnded: false }), true);
  assert.equal(shouldSuppressImeEnter({ key: 'Enter', isComposing: false, keyCode: 229 }, idle), true);
});

test('suppresses the Enter event immediately following compositionend', () => {
  assert.equal(shouldSuppressImeEnter({ key: 'Enter', isComposing: false }, { composing: false, justEnded: true }), true);
});

test('allows ordinary Enter and ignores non-Enter composition keys', () => {
  assert.equal(shouldSuppressImeEnter({ key: 'Enter', isComposing: false, keyCode: 13 }, idle), false);
  assert.equal(shouldSuppressImeEnter({ key: 'ArrowDown', isComposing: true, keyCode: 229 }, idle), false);
});
