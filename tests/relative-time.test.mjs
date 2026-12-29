import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatRelativeTime } from '../src/core/relativeTime.ts';
import { setLanguage } from '../src/core/i18n.ts';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

test('shows just now under one minute', () => {
  setLanguage('en');
  assert.equal(formatRelativeTime(NOW, NOW), 'just now');
  assert.equal(formatRelativeTime(NOW - MIN + 1, NOW), 'just now');
  assert.equal(formatRelativeTime(NOW + 5_000, NOW), 'just now');
});

test('formats minutes, hours, days and weeks', () => {
  setLanguage('en');
  assert.equal(formatRelativeTime(NOW - MIN, NOW), '1 min ago');
  assert.equal(formatRelativeTime(NOW - 5 * MIN, NOW), '5 mins ago');
  assert.equal(formatRelativeTime(NOW - HOUR, NOW), '1 hr ago');
  assert.equal(formatRelativeTime(NOW - 2 * HOUR, NOW), '2 hrs ago');
  assert.equal(formatRelativeTime(NOW - DAY, NOW), '1 day ago');
  assert.equal(formatRelativeTime(NOW - 3 * DAY, NOW), '3 days ago');
  assert.equal(formatRelativeTime(NOW - WEEK, NOW), '1 wk ago');
  assert.equal(formatRelativeTime(NOW - 3 * WEEK, NOW), '3 wks ago');
});

test('uses the next unit only once the lower one is complete', () => {
  setLanguage('en');
  assert.equal(formatRelativeTime(NOW - HOUR + 1, NOW), '59 mins ago');
  assert.equal(formatRelativeTime(NOW - DAY + 1, NOW), '23 hrs ago');
  assert.equal(formatRelativeTime(NOW - WEEK + 1, NOW), '6 days ago');
});

test('switches to months only after four weeks', () => {
  setLanguage('en');
  assert.equal(formatRelativeTime(NOW - 4 * WEEK, NOW), '4 wks ago');
  assert.equal(formatRelativeTime(NOW - 4 * WEEK - DAY, NOW), '1 mo ago');
  assert.equal(formatRelativeTime(NOW - 5 * WEEK, NOW), '1 mo ago');
  assert.equal(formatRelativeTime(NOW - 8 * WEEK, NOW), '2 mos ago');
  assert.equal(formatRelativeTime(NOW - 365 * DAY, NOW), '13 mos ago');
});

test('localizes units and the ago suffix', () => {
  try {
    setLanguage('zh-CN');
    assert.equal(formatRelativeTime(NOW, NOW), '刚刚');
    assert.equal(formatRelativeTime(NOW - 5 * MIN, NOW), '5 分钟前');
    assert.equal(formatRelativeTime(NOW - 2 * HOUR, NOW), '2 小时前');
    assert.equal(formatRelativeTime(NOW - 3 * DAY, NOW), '3 天前');
    assert.equal(formatRelativeTime(NOW - 3 * WEEK, NOW), '3 周前');
    assert.equal(formatRelativeTime(NOW - 8 * WEEK, NOW), '2 个月前');

    setLanguage('zh-TW');
    assert.equal(formatRelativeTime(NOW, NOW), '剛剛');
    assert.equal(formatRelativeTime(NOW - 5 * MIN, NOW), '5 分鐘前');
    assert.equal(formatRelativeTime(NOW - 2 * HOUR, NOW), '2 小時前');
    assert.equal(formatRelativeTime(NOW - 3 * WEEK, NOW), '3 週前');
    assert.equal(formatRelativeTime(NOW - 8 * WEEK, NOW), '2 個月前');
  } finally {
    setLanguage('en');
  }
});
