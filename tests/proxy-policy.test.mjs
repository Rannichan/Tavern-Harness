import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { lookup } from 'node:dns/promises';
import {
  buildRequestOptions,
  isBlockedAddress,
  parseProxyTarget,
  proxyRequestHeaders,
  proxyResponseHeaders,
  selectPinnedAddress,
} from '../src/core/proxyPolicy.ts';

/** 起一个回显请求头的目标服务，模拟用户自己的推理服务。 */
async function startTarget() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'upstream=1; Path=/' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  // 模拟真实的推理服务：监听全部地址，localhost 解析到 ::1 或 127.0.0.1 都能连上
  await new Promise((resolve) => server.listen(0, resolve));
  return { port: server.address().port, seen, close: () => new Promise((resolve) => server.close(resolve)) };
}

function requestThrough(options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: proxyResponseHeaders(res.headers), body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('目标解析：局域网、HTTPS、IPv6 与 query 都按原样还原', () => {
  assert.deepEqual(parseProxyTarget('/api/192.168.50.175:8788/v1/models'), {
    protocol: 'http:', hostname: '192.168.50.175', port: 8788, path: '/v1/models',
  });
  assert.deepEqual(parseProxyTarget('/api/https/ark.cn-beijing.volces.com/api/v3/chat/completions?x=1'), {
    protocol: 'https:', hostname: 'ark.cn-beijing.volces.com', port: 443, path: '/api/v3/chat/completions?x=1',
  });
  assert.deepEqual(parseProxyTarget('/api/[::1]:11434/api/tags'), {
    protocol: 'http:', hostname: '::1', port: 11434, path: '/api/tags',
  });
  // 端口缺省按协议补全，不带端口的 https 目标是 443 而不是 80
  assert.equal(parseProxyTarget('/api/https/example.com/v1')?.port, 443);
  assert.equal(parseProxyTarget('/api/example.com/v1')?.port, 80);
  // 尾斜杠归一，路径始终以 / 开头
  assert.equal(parseProxyTarget('/api/example.com')?.path, '/');
});

test('目标解析：非法端口、缺主机、账号信息、非 http(s) 一律拒绝而不是抛异常', () => {
  for (const url of [
    '/api/127.0.0.1:-1/x',
    '/api/127.0.0.1:70000/x',
    '/api/127.0.0.1:abc/x',
    '/api/https/',
    '/api/https',
    '/api/user:pass@example.com/x',
    '/api/',
    '/api',
    '/not-api/x',
  ]) {
    assert.equal(parseProxyTarget(url), null, url);
  }
});

test('地址分类：拦住链路本地与云元数据，保留真正的私网目标', () => {
  const blocked = [
    '169.254.169.254',
    '169.254.1.1',
    '100.100.100.200',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    'fe80::1',
    'fd00:ec2::254',
    'ff02::1',
    '::',
    '::ffff:169.254.169.254',
    'not-an-address',
  ];
  for (const address of blocked) assert.equal(isBlockedAddress(address), true, address);

  const allowed = [
    '127.0.0.1',
    '::1',
    '192.168.1.20',
    '10.0.0.5',
    '172.16.3.4',
    '100.64.0.7',
    '198.18.0.1',
    '1.1.1.1',
    'fd12:3456::1',
    '::ffff:192.168.1.20',
  ];
  for (const address of allowed) assert.equal(isBlockedAddress(address), false, address);
});

test('地址选择：任一解析结果落在禁止段即整体拒绝，空结果不是放行', () => {
  assert.deepEqual(selectPinnedAddress([{ address: '192.168.1.20', family: 4 }]), {
    ok: true, pinned: { address: '192.168.1.20', family: 4 },
  });
  const rebound = selectPinnedAddress([
    { address: '93.184.216.34', family: 4 },
    { address: '169.254.169.254', family: 4 },
  ]);
  assert.equal(rebound.ok, false);
  assert.equal(rebound.status, 403);
  assert.equal(rebound.code, 'blocked-address');
  assert.equal(selectPinnedAddress([]).ok, false);
});

test('请求头策略：不带本应用 Cookie 与来源标记，保留网关需要的 Authorization', () => {
  const target = parseProxyTarget('/api/192.168.1.20:8788/v1/chat');
  const headers = proxyRequestHeaders({
    host: '127.0.0.1:5173',
    cookie: 'tav=secret',
    authorization: 'Bearer key',
    'content-type': 'application/json',
    accept: 'text/event-stream',
    origin: 'http://127.0.0.1:5173',
    referer: 'http://127.0.0.1:5173/',
    connection: 'keep-alive',
    'sec-fetch-site': 'same-origin',
    'x-forwarded-for': '127.0.0.1',
    'x-command-service-token': 'internal',
    'x-persistence-service-token': 'internal',
  }, target);

  assert.equal(headers.host, '192.168.1.20:8788');
  assert.equal(headers.authorization, 'Bearer key');
  assert.equal(headers['content-type'], 'application/json');
  assert.equal(headers.accept, 'text/event-stream');
  for (const name of [
    'cookie', 'origin', 'referer', 'connection', 'sec-fetch-site',
    'x-forwarded-for', 'x-command-service-token', 'x-persistence-service-token',
  ]) {
    assert.equal(headers[name], undefined, name);
  }
});

test('响应头策略：上游 Set-Cookie 不会写进本应用来源', () => {
  const headers = proxyResponseHeaders({
    'content-type': 'application/json',
    'set-cookie': ['a=1; Path=/'],
    connection: 'keep-alive',
    'keep-alive': 'timeout=5',
    'transfer-encoding': 'chunked',
    'x-request-id': 'abc',
  });
  assert.deepEqual(headers, { 'content-type': 'application/json', 'x-request-id': 'abc' });
});

test('请求参数：连接固定到已校验地址，TLS 仍按域名校验证书', () => {
  const target = parseProxyTarget('/api/https/api.example.com/v1');
  const options = buildRequestOptions(target, { address: '93.184.216.34', family: 4 }, 'POST', {});
  assert.equal(options.hostname, 'api.example.com');
  assert.equal(options.servername, 'api.example.com');
  assert.equal(options.port, 443);
  let pinned = null;
  options.lookup('api.example.com', {}, (error, address, family) => { pinned = { error, address, family }; });
  assert.deepEqual(pinned, { error: null, address: '93.184.216.34', family: 4 });

  // IP 目标不需要 SNI，否则 TLS 会把 IP 当主机名去校验证书
  const literal = buildRequestOptions(parseProxyTarget('/api/192.168.1.20:8788/v1'), { address: '192.168.1.20', family: 4 }, 'GET', {});
  assert.equal(literal.servername, undefined);
});

test('端到端：经真实 http 请求转发到目标服务，连接走固定地址', async () => {
  const target = await startTarget();
  try {
    const parsed = parseProxyTarget(`/api/localhost:${target.port}/v1/chat/completions?stream=false`);
    assert.ok(parsed);
    const resolution = selectPinnedAddress(await lookup(parsed.hostname, { all: true }));
    assert.equal(resolution.ok, true);

    const payload = JSON.stringify({ model: 'local' });
    const headers = proxyRequestHeaders({
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
      authorization: 'Bearer key',
      cookie: 'tav=secret',
      origin: 'http://127.0.0.1:5173',
      'sec-fetch-site': 'same-origin',
    }, parsed);

    const response = await requestThrough(
      buildRequestOptions(parsed, resolution.pinned, 'POST', headers),
      payload,
    );

    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.body), { ok: true });
    // 上游写下的 Cookie 被挡在应用来源之外
    assert.equal(response.headers['set-cookie'], undefined);

    assert.equal(target.seen.length, 1);
    const received = target.seen[0];
    assert.equal(received.url, '/v1/chat/completions?stream=false');
    assert.equal(received.body, payload);
    assert.equal(received.headers.host, `localhost:${target.port}`);
    assert.equal(received.headers.authorization, 'Bearer key');
    assert.equal(received.headers.cookie, undefined);
    assert.equal(received.headers.origin, undefined);
    assert.equal(received.headers['sec-fetch-site'], undefined);
  } finally {
    await target.close();
  }
});
