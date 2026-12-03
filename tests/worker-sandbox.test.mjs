import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { createScriptWorkerSource } from '../src/core/tools/scriptSandbox.ts';

const NETWORK_AND_STORAGE = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'WebTransport',
  'BroadcastChannel',
  'importScripts',
  'Worker',
  'SharedWorker',
  'indexedDB',
  'caches',
];

/**
 * 造一个 Worker 全局：这些 API 挂在原型上，和浏览器里
 * DedicatedWorkerGlobalScope.prototype 的位置一致。
 */
function createWorkerRealm(code) {
  const posted = [];
  const proto = Object.fromEntries(NETWORK_AND_STORAGE.map((name) => [name, () => {}]));
  proto.indexedDB = {};
  proto.caches = {};
  const scope = Object.create(proto);
  scope.postMessage = (message) => posted.push(message);
  const context = vm.createContext({ self: scope, setTimeout, clearTimeout, console });
  vm.runInContext(createScriptWorkerSource(code), context, { filename: 'sandbox-worker.js' });
  return { scope, posted };
}

/** 等到微任务与定时器都跑完，再看 Worker 发出的消息。 */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** vm 里的对象来自另一个 realm，只比较值，不比较原型。 */
function lastResult(posted) {
  const last = posted.findLast((message) => message && ('__result__' in message || '__error__' in message));
  if (!last) return undefined;
  return '__error__' in last ? `ERROR: ${last.__error__}` : last.__result__;
}

test('启动后清掉网络与存储全局，且原型上也无法恢复', () => {
  const { scope } = createWorkerRealm('return 1;');
  for (const name of NETWORK_AND_STORAGE) {
    assert.equal(scope[name], undefined, `${name} should be gone`);
    assert.equal(Object.getPrototypeOf(scope)[name], undefined, `${name} must be gone from the prototype too`);
  }
  // 重新赋值拿不回来：严格模式下直接抛错，非严格模式下静默失败
  try {
    scope.fetch = () => {};
  } catch {
    /* 只读属性，赋值被拒绝 */
  }
  assert.equal(scope.fetch, undefined);
});

test('桥接仍然可用：$read 走 postMessage，结果回传给技能', async () => {
  const { scope, posted } = createWorkerRealm('return await $read("notes/a.txt");');
  scope.onmessage({ data: { input: { anything: 1 } } });

  const bridge = posted.find((message) => message.__bridge__);
  assert.ok(bridge, 'the worker must ask the main thread through the bridge');
  assert.equal(bridge.method, 'read');
  assert.equal(bridge.payload.path, 'notes/a.txt');

  scope.onmessage({ data: { __bridge_resp__: true, id: bridge.id, ok: true, result: { content: 'hello' } } });
  await flush();

  assert.equal(lastResult(posted), 'hello');
});

test('桥接失败以 Error 形式抛回技能，技能可以 try/catch', async () => {
  const { scope, posted } = createWorkerRealm(`
    try {
      await $write('a.txt', 'x');
      return 'unexpected';
    } catch (e) {
      return e.message;
    }
  `);
  scope.onmessage({ data: { input: {} } });
  const bridge = posted.find((message) => message.__bridge__);
  scope.onmessage({ data: { __bridge_resp__: true, id: bridge.id, ok: false, error: 'disk full' } });
  await flush();

  assert.equal(lastResult(posted), 'disk full');
});

test('并发桥接请求有上限：第 17 个起直接拒绝', async () => {
  const { scope, posted } = createWorkerRealm(`
    const pending = [];
    for (let i = 0; i < 20; i++) pending.push($read('f' + i));
    const settled = await Promise.allSettled(pending);
    return settled.filter((entry) => entry.status === 'rejected').length;
  `);
  scope.onmessage({ data: { input: {} } });
  await flush();

  const bridges = posted.filter((message) => message.__bridge__);
  assert.equal(bridges.length, 16);

  for (const bridge of bridges) {
    scope.onmessage({ data: { __bridge_resp__: true, id: bridge.id, ok: true, result: { content: 'x' } } });
  }
  await flush();

  assert.equal(lastResult(posted), 4);
});

test('技能代码里的替换标记不会被当成模板模式改写', async () => {
  // 用数组拼接构造，避免测试文件本身又遇到同类替换问题
  const markers = ['$&', '$`', "$'", '$$'].join(' ');
  const { scope, posted } = createWorkerRealm(`return ${JSON.stringify(markers)};`);
  scope.onmessage({ data: { input: {} } });
  await flush();

  assert.equal(lastResult(posted), markers);
});
