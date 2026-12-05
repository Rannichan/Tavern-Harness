import assert from 'node:assert/strict';
import { test } from 'node:test';

const STORAGE_KEY = 'tavern-harness:manual-progress';
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => {
    storage.set(key, String(value));
  },
};

const {
  MANUAL_CHAPTER_IDS,
  allManualChaptersCompleted,
  completedManualChapters,
  markManualChapterCompleted,
} = await import('../src/core/manualProgress.ts');

test('starts with every chapter unread', () => {
  assert.deepEqual([...completedManualChapters()], []);
  assert.equal(allManualChaptersCompleted(), false);
});

test('returns a stable snapshot while storage is unchanged', () => {
  // useSyncExternalStore requires the same reference between notifications.
  assert.equal(completedManualChapters(), completedManualChapters());
  assert.equal(completedManualChapters().size, 0);
});

test('marking one chapter persists it without completing the rest', () => {
  markManualChapterCompleted('two');
  assert.deepEqual([...completedManualChapters()], ['two']);
  assert.equal(allManualChaptersCompleted(), false);
  assert.deepEqual(JSON.parse(storage.get(STORAGE_KEY)), ['two']);
});

test('completing every chapter reports the manual as finished', () => {
  for (const id of MANUAL_CHAPTER_IDS) markManualChapterCompleted(id);
  assert.equal(completedManualChapters().size, MANUAL_CHAPTER_IDS.length);
  assert.equal(allManualChaptersCompleted(), true);
  assert.deepEqual(JSON.parse(storage.get(STORAGE_KEY)), [...MANUAL_CHAPTER_IDS]);
});

test('ignores unknown ids and corrupted progress data', () => {
  storage.set(STORAGE_KEY, JSON.stringify(['one', 'unknown']));
  assert.deepEqual([...completedManualChapters()], ['one']);

  storage.set(STORAGE_KEY, '{not json');
  assert.deepEqual([...completedManualChapters()], []);
  assert.equal(allManualChaptersCompleted(), false);
});
