import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { createCorsProxyMiddleware, createGithubOAuthProxyMiddleware } from '../server/local-service/http-middlewares.mjs';
import { GITHUB_DEVICE_CODE_PATH } from '../server/local-service/github-device-flow.mjs';
import { createPersistenceProxy } from '../server/local-service/persistence-proxy.mjs';
import { createSandboxProxy } from '../server/local-service/sandbox-proxy.mjs';

const RESPONSE_TIMEOUT_MS = 5000;

function withTimeout(promise, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), RESPONSE_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

function createFakeRequest() {
  const request = new Writable({
    // 真实 ClientRequest 在 end() 后仍等待响应；autoDestroy 会让模拟请求提前关闭，
    // 导致后续 destroy(error) 不再触发 error 事件。
    autoDestroy: false,
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  // GitHub 代理会设置请求超时；其余代理只用 end/pipe 和 error。
  request.setTimeout = () => request;
  return request;
}

/** 拦截代理对上游的请求，方便模拟“响应头前/后出错”。 */
function interceptRequests(module) {
  const original = module.request;
  let resolveNext;
  const next = new Promise((resolve) => {
    resolveNext = resolve;
  });
  module.request = (options, callback) => {
    const request = createFakeRequest();
    resolveNext?.({ options, callback, request });
    resolveNext = null;
    return request;
  };
  return {
    next,
    restore() {
      module.request = original;
    },
  };
}

async function startProxyServer(middleware) {
  const server = http.createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
      return;
    }
    middleware(req, res, () => {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      }),
  };
}

async function readOutcome(responsePromise) {
  try {
    const response = await responsePromise;
    try {
      return { status: response.status, body: await response.text() };
    } catch {
      return { aborted: true };
    }
  } catch {
    return { aborted: true };
  }
}

async function fakeProjectRoot(scriptName, exportName) {
  const root = await mkdtemp(join(tmpdir(), 'tavern-proxy-test-'));
  await writeFile(
    join(root, scriptName),
    `export async function ${exportName}() { return { port: 7000, close: async () => {} }; }\n`,
  );
  return root;
}

async function createCorsFixture() {
  return {
    middleware: createCorsProxyMiddleware(),
    path: '/api/127.0.0.1:8788/v1/models',
    init: { method: 'GET' },
    expectedBody: 'proxy error: boom',
    cleanup: async () => {},
  };
}

async function createPersistenceFixture() {
  const root = await fakeProjectRoot('persistence-server.mjs', 'startPersistenceServer');
  const proxy = createPersistenceProxy({
    projectRoot: root,
    runtime: 'in-process',
    env: { ...process.env, TAVERN_HARNESS_RUNTIME_DIR: root },
  });
  return {
    middleware: proxy.middleware,
    path: '/api-v3/lock/status',
    init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    expectedBody: JSON.stringify({ ok: false, message: 'Persistence proxy error: boom' }),
    cleanup: async () => {
      await proxy.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function createSandboxFixture() {
  const root = await fakeProjectRoot('sandbox-server.mjs', 'startSandboxServer');
  const proxy = createSandboxProxy({
    projectRoot: root,
    runtime: 'in-process',
    env: { ...process.env, TAVERN_HARNESS_RUNTIME_DIR: root },
  });
  return {
    middleware: proxy.middleware,
    path: '/api-v2/file_list',
    init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"session":"test"}' },
    expectedBody: JSON.stringify({ ok: false, message: 'sandbox proxy error: boom' }),
    cleanup: async () => {
      await proxy.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

const proxyCases = [
  { name: 'CORS 代理', create: createCorsFixture },
  { name: '持久化代理', create: createPersistenceFixture },
  { name: '沙箱代理', create: createSandboxFixture },
];

for (const proxyCase of proxyCases) {
  test(`${proxyCase.name}：上游在响应头之前出错时返回 502`, async () => {
    const fixture = await proxyCase.create();
    const intercept = interceptRequests(http);
    let server;
    try {
      server = await startProxyServer(fixture.middleware);
      const outcomePromise = readOutcome(fetch(server.base + fixture.path, fixture.init));
      const entry = await withTimeout(intercept.next, 'proxy upstream request');
      entry.request.emit('error', new Error('boom'));

      const outcome = await withTimeout(outcomePromise, 'proxy error response');
      assert.equal(outcome.status, 502);
      assert.equal(outcome.body, fixture.expectedBody);
      assert.equal(await (await fetch(server.base + '/healthz')).text(), 'ok');
    } finally {
      intercept.restore();
      await server?.close();
      await fixture.cleanup();
    }
  });

  test(`${proxyCase.name}：上游在响应头之后出错时结束连接而不是重复写头`, async () => {
    const fixture = await proxyCase.create();
    const intercept = interceptRequests(http);
    let server;
    let upstream;
    try {
      server = await startProxyServer(fixture.middleware);
      const outcomePromise = readOutcome(fetch(server.base + fixture.path, fixture.init));
      const entry = await withTimeout(intercept.next, 'proxy upstream request');

      upstream = new PassThrough();
      upstream.statusCode = 200;
      upstream.headers = { 'content-type': 'text/plain' };
      entry.callback(upstream);
      // 此时代理已经把上游响应头写给客户端；旧实现会在这里再次 writeHead(502)。
      entry.request.emit('error', new Error('boom-after-headers'));

      const outcome = await withTimeout(outcomePromise, 'aborted proxy response');
      assert.equal(outcome.aborted, true, '响应连接应被终止，而不是成功返回');
      assert.equal(await (await fetch(server.base + '/healthz')).text(), 'ok', '代理进程仍应可继续服务');
    } finally {
      upstream?.destroy();
      intercept.restore();
      await server?.close();
      await fixture.cleanup();
    }
  });
}

test('GitHub OAuth 代理：拒绝超过 64 KiB 的上游响应', async () => {
  const intercept = interceptRequests(https);
  let server;
  let upstream;
  try {
    server = await startProxyServer(createGithubOAuthProxyMiddleware('test'));
    const outcomePromise = readOutcome(fetch(server.base + GITHUB_DEVICE_CODE_PATH, { method: 'POST' }));
    const entry = await withTimeout(intercept.next, 'github upstream request');

    upstream = new PassThrough();
    upstream.statusCode = 200;
    upstream.headers = { 'content-type': 'application/json' };
    entry.callback(upstream);
    // 旧实现会静默丢弃超限部分，并把截断内容按 200 返回。
    upstream.write(Buffer.alloc(64 * 1024 + 1, 0x20));
    upstream.end();

    const outcome = await withTimeout(outcomePromise, 'github error response');
    assert.equal(outcome.status, 502);
    assert.match(JSON.parse(outcome.body).message, /GitHub response exceeded 64 KiB/);
  } finally {
    upstream?.destroy();
    intercept.restore();
    await server?.close();
  }
});
