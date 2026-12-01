import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DISPLAY_SUBMIT_MESSAGE_TYPE,
  normalizeDisplaySubmissionAccess,
  normalizeDisplaySubmissionOptions,
  normalizePostSubmitBehavior,
  parseDisplaySubmitRequest,
  postDisplaySubmitAccepted,
  postDisplaySubmitResult,
  shouldReloadHtmlPreview,
} from '../src/core/displaySubmission.ts';
import { BUILTIN_TOOLS } from '../src/core/toolDefinitions.ts';

test('native file_display exposes explicit submission options', () => {
  const tool = BUILTIN_TOOLS.find((candidate) => candidate.function.name === 'file_display');
  assert.ok(tool);
  const properties = tool.function.parameters.properties;
  assert.equal(properties.allowMessageSubmission.type, 'boolean');
  assert.equal(properties.allowMessageSubmission.default, false);
  assert.deepEqual(properties.postSubmitBehavior.enum, ['keep-open', 'close']);
  assert.equal(properties.postSubmitBehavior.default, 'keep-open');
});

test('only HTML with an explicit grant receives submission access', () => {
  assert.equal(normalizeDisplaySubmissionAccess('html', 'available'), 'available');
  assert.equal(normalizeDisplaySubmissionAccess('html', undefined), 'unavailable');
  assert.equal(normalizeDisplaySubmissionAccess('text', 'available'), 'unavailable');
});

test('display submission requires an explicit HTML grant', () => {
  assert.deepEqual(normalizeDisplaySubmissionOptions('html', true, 'close'), {
    submissionAccess: 'available',
    postSubmitBehavior: 'close',
  });
  assert.deepEqual(normalizeDisplaySubmissionOptions('html', false, 'close'), {
    submissionAccess: 'unavailable',
    postSubmitBehavior: 'keep-open',
  });
  assert.deepEqual(normalizeDisplaySubmissionOptions('html', undefined, 'close'), {
    submissionAccess: 'unavailable',
    postSubmitBehavior: 'keep-open',
  });
  assert.deepEqual(normalizeDisplaySubmissionOptions('text', true, 'close'), {
    submissionAccess: 'unavailable',
    postSubmitBehavior: 'keep-open',
  });
});

test('post-submit behavior is ignored without submission access', () => {
  assert.equal(normalizePostSubmitBehavior('html', 'close', 'available'), 'close');
  assert.equal(normalizePostSubmitBehavior('html', 'close', 'unavailable'), 'keep-open');
  assert.equal(normalizePostSubmitBehavior('text', 'close', 'available'), 'keep-open');
  assert.equal(normalizePostSubmitBehavior('html', undefined, 'available'), 'keep-open');
});

test('submission acknowledgement supports sandboxed iframe opaque origins', () => {
  const calls = [];
  postDisplaySubmitAccepted({ postMessage: (...args) => calls.push(args) }, 'request-1');
  postDisplaySubmitResult({ postMessage: (...args) => calls.push(args) }, false, 'request-2');
  assert.deepEqual(calls, [
    [{
      type: 'tavern-harness:submit-user-message-result',
      requestId: 'request-1',
      accepted: true,
    }, '*'],
    [{
      type: 'tavern-harness:submit-user-message-result',
      requestId: 'request-2',
      accepted: false,
    }, '*'],
  ]);
});

test('HTML previews reload when re-displayed with a new instanceId', () => {
  assert.equal(shouldReloadHtmlPreview('html', 'inst-1', 'inst-2'), true);
  assert.equal(shouldReloadHtmlPreview('html', 'inst-1', 'inst-1'), false);
  assert.equal(shouldReloadHtmlPreview('text', 'inst-1', 'inst-2'), false);
  assert.equal(shouldReloadHtmlPreview('image', 'inst-1', 'inst-2'), false);
});

test('display submission accepts one non-empty user message shape', () => {
  assert.deepEqual(
    parseDisplaySubmitRequest({ type: DISPLAY_SUBMIT_MESSAGE_TYPE, requestId: 'request-1', message: '  choose north  ' }),
    { type: DISPLAY_SUBMIT_MESSAGE_TYPE, requestId: 'request-1', message: 'choose north' },
  );
  assert.equal(parseDisplaySubmitRequest({ type: DISPLAY_SUBMIT_MESSAGE_TYPE, message: '   ' }), null);
  assert.equal(parseDisplaySubmitRequest({ type: 'other', message: 'choose north' }), null);
  assert.equal(parseDisplaySubmitRequest({ type: DISPLAY_SUBMIT_MESSAGE_TYPE, message: 42 }), null);
});
