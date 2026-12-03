/**
 * 生成式技能的 JavaScript 沙箱：Worker 启动代码 + 能力清理。
 *
 * 技能代码由模型生成，按不可信代码对待。它能用的只有主线程桥接出来的
 * 工作区读写（$read / $write / $append / $list / $display），网络与存储
 * 能力在启动时全部清掉——包括原型链上的同一份定义，避免
 * `Object.getPrototypeOf(self).fetch.call(self, ...)` 这类恢复手法。
 *
 * 页面 CSP 是第二道闸：Worker 继承文档的 script-src，因此 `import()` 也
 * 到不了外部主机，起不到把数据编码进 URL 外带的作用。
 */

/** 主线程同时处理的工作区请求上限：超出直接拒绝，单个技能无法把主线程打满。 */
const MAX_CONCURRENT_BRIDGE_CALLS = 16;

/** 要清掉的全局：外带通道（网络）与跨会话持久化（存储）。 */
const BLOCKED_GLOBALS = [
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

const HARDENING = `
(() => {
  const BLOCKED = ${JSON.stringify(BLOCKED_GLOBALS)};
  // 逐层清理原型：只删 self 上的属性挡不住 Object.getPrototypeOf(self).fetch。
  // 循环在原型为 null 的对象前停下，不会碰到 Object.prototype。
  let scope = self;
  while (scope && Object.getPrototypeOf(scope) !== null) {
    for (const name of BLOCKED) {
      if (!(name in scope)) continue;
      try {
        Object.defineProperty(scope, name, {
          value: undefined,
          writable: false,
          configurable: false,
          enumerable: false,
        });
      } catch {
        try { delete scope[name]; } catch {}
      }
    }
    scope = Object.getPrototypeOf(scope);
  }
})();
`;

const BOOT = `
${HARDENING}
self.__pending = new Map();
self.__seq = 0;
self.__bridge = (method, payload) => new Promise((resolve, reject) => {
  if (self.__pending.size >= ${MAX_CONCURRENT_BRIDGE_CALLS}) {
    reject(new Error('Too many concurrent workspace requests'));
    return;
  }
  const id = ++self.__seq;
  self.__pending.set(id, { resolve, reject });
  self.postMessage({ __bridge__: true, id, method, payload });
});
self.__req = async (name, payload) => {
  const r = await self.__bridge(name, payload);
  if (r && r.ok === false) throw new Error(r.error || 'Operation failed');
  return r;
};
self.__run = async (ev) => {
  const input = ev.input;
  const $read = async (p) => (await self.__req('read', { path: p })).content;
  const $write = async (p, c) => (await self.__req('write', { path: p, content: c })).result;
  const $append = async (p, c) => (await self.__req('append', { path: p, content: c })).result;
  const $list = async () => (await self.__req('list', {})).files;
  const $display = async (p, options = {}) => (await self.__req('display', { path: p, options })).result;
  try {
    const fn = new Function('input', '$read', '$write', '$append', '$list', '$display', CODE_FN);
    const result = await fn(input, $read, $write, $append, $list, $display);
    let safe;
    try {
      safe = JSON.parse(JSON.stringify(result ?? null));
    } catch (e) {
      self.postMessage({ __error__: 'Result is not serializable: ' + String(e) });
      return;
    }
    self.postMessage({ __result__: safe });
  } catch (e) {
    self.postMessage({ __error__: String((e && e.message) || e) });
  }
};
self.onmessage = (ev) => {
  const d = ev.data;
  if (d && d.__bridge_resp__) {
    const p = self.__pending.get(d.id);
    if (!p) return;
    self.__pending.delete(d.id);
    if (d.ok) p.resolve(d.result); else p.reject(new Error(d.error));
    return;
  }
  self.__run(d);
};
`;

/**
 * 生成完整的 Worker 源码：清理能力、挂上桥接，再把技能代码包成 async 函数体。
 * 函数体内声明 `let result`，兼容旧式 `result = {...}` 写法。
 */
export function createScriptWorkerSource(code: string): string {
  const codeFn = `return (async () => { "use strict";\nlet result;\n${code}\nreturn result; })();`;
  // 用函数形式替换：用户代码里的 $& / $' 不会被当成替换模式
  return BOOT.replace('CODE_FN', () => JSON.stringify(codeFn));
}
