import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeDisplayIdentity } from '../src/core/displayIdentity.ts';

test('activeDisplayIdentity normalizes equivalent workspace paths', () => {
  assert.equal(
    activeDisplayIdentity({ sessionId: 42, path: './reports\\daily/../summary.html' }),
    '42:reports/summary.html',
  );
});

test('activeDisplayIdentity isolates identical paths by session', () => {
  assert.notEqual(
    activeDisplayIdentity({ sessionId: 1, path: 'summary.html' }),
    activeDisplayIdentity({ sessionId: 2, path: 'summary.html' }),
  );
  assert.equal(
    activeDisplayIdentity({ sessionId: null, path: 'summary.html' }),
    'shared:summary.html',
  );
});
