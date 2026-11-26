import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DISPLAY_SUBMIT_MESSAGE_TYPE,
  normalizeDisplaySubmissionAccess,
  normalizePostSubmitBehavior,
  parseDisplaySubmitRequest,
  postDisplaySubmitAccepted,
} from './src/core/displaySubmission.ts';
import { BUILTIN_TOOLS } from './src/core/toolDefinitions.ts';

test('native file_display exposes no submission behavior parameter', () => {
  const tool = BUILTIN_TOOLS.find((candidate) => candidate.function.name === 'file_display');
  assert.ok(tool);
  assert.equal(Object.hasOwn(tool.function.parameters.properties, 'postSubmitBehavior'), false);
});

test('only HTML with an explicit grant receives submission access', () => {
  assert.equal(normalizeDisplaySubmissionAccess('html', 'available'), 'available');
  assert.equal(normalizeDisplaySubmissionAccess('html', undefined), 'unavailable');
  assert.equal(normalizeDisplaySubmissionAccess('text', 'available'), 'unavailable');
});

test('post-submit close is available only for HTML', () => {
  assert.equal(normalizePostSubmitBehavior('html', 'close'), 'close');
  assert.equal(normalizePostSubmitBehavior('text', 'close'), 'keep-open');
  assert.equal(normalizePostSubmitBehavior('html', undefined), 'keep-open');
});

test('submission acknowledgement supports sandboxed iframe opaque origins', () => {
  const calls = [];
  postDisplaySubmitAccepted({ postMessage: (...args) => calls.push(args) }, 'request-1');
  assert.deepEqual(calls, [[{
    type: 'tavern-harness:submit-player-message-result',
    requestId: 'request-1',
    accepted: true,
  }, '*']]);
});

test('display submission accepts one non-empty player text shape', () => {
  assert.deepEqual(
    parseDisplaySubmitRequest({ type: DISPLAY_SUBMIT_MESSAGE_TYPE, requestId: 'request-1', message: '  choose north  ' }),
    { type: DISPLAY_SUBMIT_MESSAGE_TYPE, requestId: 'request-1', message: 'choose north' },
  );
  assert.equal(parseDisplaySubmitRequest({ type: DISPLAY_SUBMIT_MESSAGE_TYPE, message: '   ' }), null);
  assert.equal(parseDisplaySubmitRequest({ type: 'other', message: 'choose north' }), null);
  assert.equal(parseDisplaySubmitRequest({ type: DISPLAY_SUBMIT_MESSAGE_TYPE, message: 42 }), null);
});
