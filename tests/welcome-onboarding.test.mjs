import assert from 'node:assert/strict';
import { test } from 'node:test';

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => {
    storage.set(key, String(value));
  },
};

const WELCOME_KEY = 'tavern-harness:welcome-completed';
const STAR_KEY = 'tavern-harness:github-star-unlock';
const VERSION_KEY = 'tavern-harness:last-seen-version';

const { isWelcomeCompleted, markWelcomeCompleted } = await import('../src/core/welcome.ts');
const { githubStarUnlock, isGithubStarUnlocked, markGithubStarUnlocked } = await import('../src/core/githubStar.ts');
const { APP_VERSION, hasUnseenVersion, markVersionSeen } = await import('../src/core/version.ts');

test('version history read state is persisted', () => {
  assert.equal(hasUnseenVersion(), true);
  markVersionSeen();
  assert.equal(hasUnseenVersion(), false);
  assert.equal(storage.get(VERSION_KEY), APP_VERSION);
});

test('welcome ignores corrupted completion data', () => {
  storage.set(WELCOME_KEY, 'yes');
  assert.equal(isWelcomeCompleted(), false);
  storage.delete(WELCOME_KEY);
});

test('welcome flow starts uncompleted and is recorded once marked', () => {
  assert.equal(isWelcomeCompleted(), false);
  markWelcomeCompleted();
  assert.equal(isWelcomeCompleted(), true);
  assert.equal(storage.get(WELCOME_KEY), '1');
});

test('star unlock stays locked until a valid record is written', () => {
  assert.equal(githubStarUnlock(), null);
  assert.equal(isGithubStarUnlocked(), false);

  markGithubStarUnlocked('octocat');
  const record = githubStarUnlock();
  assert.equal(record?.username, 'octocat');
  assert.equal(typeof record?.starredAt, 'number');
  assert.equal(isGithubStarUnlocked(), true);
  assert.equal(JSON.parse(storage.get(STAR_KEY)).username, 'octocat');
});

test('star unlock treats corrupted or incomplete records as locked', () => {
  storage.set(STAR_KEY, '{not json');
  assert.equal(githubStarUnlock(), null);

  storage.set(STAR_KEY, JSON.stringify({ username: 'octocat' }));
  assert.equal(githubStarUnlock(), null);

  storage.set(STAR_KEY, JSON.stringify({ username: '   ', starredAt: Date.now() }));
  assert.equal(githubStarUnlock(), null);
  assert.equal(isGithubStarUnlocked(), false);
});

test('empty usernames still produce a usable unlock record', () => {
  storage.delete(STAR_KEY);
  markGithubStarUnlocked('');
  assert.equal(githubStarUnlock()?.username, 'GitHub');
});

test('unlock survives in memory when storage is unavailable', () => {
  // Runs last: the in-memory fallback is intentionally kept for the session.
  const originalSetItem = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => {
    throw new Error('quota exceeded');
  };
  try {
    markGithubStarUnlocked('offline-user');
    assert.equal(githubStarUnlock()?.username, 'offline-user');
    assert.equal(isGithubStarUnlocked(), true);
  } finally {
    globalThis.localStorage.setItem = originalSetItem;
  }
});

test('welcome completion falls back to memory when storage is unavailable', async () => {
  // Fresh module instance so the earlier completion record does not mask the fallback.
  const originalGetItem = globalThis.localStorage.getItem;
  const originalSetItem = globalThis.localStorage.setItem;
  globalThis.localStorage.getItem = () => {
    throw new Error('storage blocked');
  };
  globalThis.localStorage.setItem = () => {
    throw new Error('storage blocked');
  };
  try {
    const fresh = await import('../src/core/welcome.ts?storage-unavailable');
    assert.equal(fresh.isWelcomeCompleted(), false);
    fresh.markWelcomeCompleted();
    assert.equal(fresh.isWelcomeCompleted(), true);
  } finally {
    globalThis.localStorage.getItem = originalGetItem;
    globalThis.localStorage.setItem = originalSetItem;
  }
});

test('manual replay opens the welcome flow without clearing completion', async () => {
  const fresh = await import('../src/core/welcome.ts?replay');
  fresh.markWelcomeCompleted();
  assert.equal(fresh.isWelcomeVisible(), false);

  fresh.requestWelcomeReplay();
  assert.equal(fresh.isWelcomeVisible(), true);
  // 重看只是临时打开，不能把「已完成」记录退回未完成。
  assert.equal(fresh.isWelcomeCompleted(), true);

  fresh.markWelcomeCompleted();
  assert.equal(fresh.isWelcomeVisible(), false);
});
