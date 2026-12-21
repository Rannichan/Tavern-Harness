import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { DISPLAY_SUBMIT_TIMEOUT_MS, TAVERN_DISPLAY_BRIDGE_SCRIPT, injectTavernDisplayBridge } from '../server/local-service/display-bridge-script.mjs';

function bootBridge({ topLevel = false } = {}) {
  const listeners = new Map();
  const posted = [];
  const timeouts = [];
  const parent = {};
  const win = {
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };
  win.parent = topLevel ? win : parent;
  parent.postMessage = (data, targetOrigin) => {
    posted.push({ data, targetOrigin });
  };
  const scriptSource = TAVERN_DISPLAY_BRIDGE_SCRIPT
    .replace(/^<script[^>]*>\s*/, '')
    .replace(/\s*<\/script>$/, '');
  runInNewContext(scriptSource, {
    window: win,
    Date,
    Map,
    Promise,
    Object,
    setTimeout(fn, ms) {
      const entry = { fn, ms, cleared: false };
      timeouts.push(entry);
      return entry;
    },
    clearTimeout(entry) {
      if (entry) entry.cleared = true;
    },
  });
  return {
    api: win.tavern,
    posted,
    timeouts,
    dispatchHostReply(data, source = parent) {
      for (const fn of listeners.get('message') ?? []) {
        fn({ source, data });
      }
    },
  };
}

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

test('submitUserMessage rejects empty input and top-level standalone windows immediately', async () => {
  const topLevelBridge = bootBridge({ topLevel: true });
  assert.equal(await topLevelBridge.api.submitUserMessage('   '), false);
  assert.equal(await topLevelBridge.api.submitUserMessage('E5'), false);
  assert.equal(topLevelBridge.posted.length, 0);
  assert.equal(topLevelBridge.timeouts.length, 0);
});

test('submitUserMessage resolves explicit host acceptance and rejection without waiting for timeout', async () => {
  assert.ok(DISPLAY_SUBMIT_TIMEOUT_MS >= 10000);
  const bridge = bootBridge();

  const acceptedPromise = bridge.api.submitUserMessage('  E5  ');
  assert.equal(bridge.posted.length, 1);
  assert.equal(bridge.posted[0].data.message, 'E5');
  assert.equal(bridge.timeouts[0].ms, DISPLAY_SUBMIT_TIMEOUT_MS);
  // Ignores spoofed source before genuine parent replies.
  bridge.dispatchHostReply(
    { type: 'tavern-harness:submit-user-message-result', requestId: bridge.posted[0].data.requestId, accepted: true },
    {},
  );
  bridge.dispatchHostReply({
    type: 'tavern-harness:submit-user-message-result',
    requestId: bridge.posted[0].data.requestId,
    accepted: true,
  });
  assert.equal(await acceptedPromise, true);
  assert.equal(bridge.timeouts[0].cleared, true);

  const rejectedPromise = bridge.api.submitUserMessage('E6');
  assert.equal(bridge.posted.length, 2);
  bridge.dispatchHostReply({
    type: 'tavern-harness:submit-user-message-result',
    requestId: bridge.posted[1].data.requestId,
    accepted: false,
  });
  assert.equal(await rejectedPromise, false);
  assert.equal(bridge.timeouts[1].cleared, true);

  const timedOutPromise = bridge.api.submitUserMessage('E7');
  bridge.timeouts[2].fn();
  assert.equal(await timedOutPromise, false);
});
