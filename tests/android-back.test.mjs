import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hasBackHandler,
  registerBackHandler,
  resolveAndroidBackAction,
  runBackHandlers,
} from '../src/core/backNavigation.ts';

const base = {
  hasPendingConfirmation: false,
  hasOverlay: false,
  activeDisplayCount: 0,
  activeView: 'chat',
  activeSessionId: null,
};

test('Android back closes transient layers before leaving the current page', () => {
  assert.equal(
    resolveAndroidBackAction({ ...base, hasPendingConfirmation: true, hasOverlay: true, activeDisplayCount: 1 }),
    'reject-confirmation',
  );
  assert.equal(
    resolveAndroidBackAction({ ...base, hasOverlay: true, activeDisplayCount: 1, activeView: 'settings', activeSessionId: 3 }),
    'close-display',
    'a file display window is above ordinary modals',
  );
  assert.equal(
    resolveAndroidBackAction({ ...base, hasOverlay: true, activeView: 'settings', activeSessionId: 3 }),
    'close-overlay',
  );
  assert.equal(
    resolveAndroidBackAction({ ...base, activeView: 'settings', activeSessionId: 3 }),
    'show-chat',
  );
  assert.equal(
    resolveAndroidBackAction({ ...base, activeSessionId: 3 }),
    'show-home',
  );
  assert.equal(resolveAndroidBackAction(base), 'exit', 'only the home page may exit the app');
});

test('registered back handlers run last-in-first-out and can decline', () => {
  const calls = [];
  const removeFirst = registerBackHandler(() => {
    calls.push('first');
    return true;
  });
  const removeSecond = registerBackHandler(() => {
    calls.push('second');
    return false;
  });
  let removeThird;
  try {
    assert.equal(hasBackHandler(), true);
    assert.equal(runBackHandlers(), true);
    assert.deepEqual(calls, ['second', 'first']);
    calls.length = 0;
    removeThird = registerBackHandler(() => {
      calls.push('third');
      return true;
    });
    assert.equal(runBackHandlers(), true);
    assert.deepEqual(calls, ['third'], 'a consuming top handler stops the dispatch');
    removeThird();
    calls.length = 0;
    assert.equal(runBackHandlers(), true);
    assert.deepEqual(calls, ['second', 'first'], 'declining handlers stay registered');
  } finally {
    removeThird?.();
    removeSecond();
    removeFirst();
  }
  assert.equal(hasBackHandler(), false);
  assert.equal(runBackHandlers(), false);
});
