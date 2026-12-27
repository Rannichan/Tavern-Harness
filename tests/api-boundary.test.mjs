import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  createApiBoundary,
  evaluateBoundary,
  isApiPath,
  parseAllowedHosts,
  previewCorsHeaders,
} from '../server/local-service/api-boundary.mjs';

const DEFAULT_OPTIONS = { allowedHosts: [] };

/** 起一个只挂边界中间件的服务：放行时回 200，拦截时回 403。 */
async function startServer(options) {
  const boundary = createApiBoundary(options);
  const server = http.createServer((req, res) => {
    boundary(req, res, () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function send(port, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('Host：回环名、局域网 IP、显式域名放行，其余拒绝', () => {
  const base = { method: 'GET', url: '/api-v2/lan-address' };
  for (const host of ['localhost:5173', 'LOCALHOST.:5173', '127.0.0.1:5173', '192.168.1.20:5173', '[::1]:5173', '[::ffff:127.0.0.1]:5173', 'app.localhost:5173']) {
    assert.ok(evaluateBoundary({ ...base, headers: { host } }, DEFAULT_OPTIONS).ok, host);
  }
  assert.deepEqual(parseAllowedHosts('*.evil.com, Tavern-Box.Local:5173'), ['tavern-box.local']);
  assert.deepEqual(parseAllowedHosts('http://foo, foo/bar, evil@host, tavern-box.local, tavern-box.local'), ['tavern-box.local']);
  assert.deepEqual(parseAllowedHosts(undefined), []);

  const withDomain = { allowedHosts: parseAllowedHosts('evil.example, tavern-box.local') };
  for (const host of ['evil.example', 'tavern-box.local:5173']) {
    assert.ok(evaluateBoundary({ ...base, headers: { host } }, withDomain).ok, host);
  }
  for (const host of ['other.example:5173', 'localhost.evil.example:5173', 'tavern-box.local.evil.example:5173', '999.999.999.999:5173']) {
    assert.equal(evaluateBoundary({ ...base, headers: { host } }, withDomain).ok, false, host);
  }
  assert.equal(evaluateBoundary({ ...base, headers: {} }, DEFAULT_OPTIONS).ok, false);
});

test('DNS rebinding：Host 与 Origin 同时是攻击者域名也拒绝', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `evil.example:${port}`;
    const res = await send(port, '/api-v3/records/list', {
      headers: { Host: host, Origin: `http://${host}`, 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(res.status, 403);
    assert.match(res.body, /untrusted-host/);
  } finally {
    await close();
  }
});

test('Origin：同源放行，跨源、空来源、opaque origin 拒绝', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `localhost:${port}`;
    const sameOrigin = await send(port, '/api-v3/records/bulk-update', {
      method: 'POST',
      headers: { Host: host, Origin: `http://${host}`, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    });
    assert.equal(sameOrigin.status, 200);

    const dottedHost = `localhost.:${port}`;
    const dottedSameOrigin = await send(port, '/api-v3/records/bulk-update', {
      method: 'POST',
      headers: { Host: dottedHost, Origin: `http://${dottedHost}`, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    });
    assert.equal(dottedSameOrigin.status, 200);

    const crossOrigin = await send(port, '/api-v3/records/bulk-update', {
      method: 'POST',
      headers: { Host: host, Origin: 'http://evil.example', 'Content-Type': 'application/json' },
    });
    assert.equal(crossOrigin.status, 403);
    assert.match(crossOrigin.body, /origin-mismatch/);

    const opaque = await send(port, '/api-v3/records/bulk-update', {
      method: 'POST',
      headers: { Host: host, Origin: 'null', 'Content-Type': 'application/json' },
    });
    assert.equal(opaque.status, 403);
    assert.match(opaque.body, /opaque-origin/);
  } finally {
    await close();
  }
});

test('Fetch Metadata：cross-site 与 no-cors 的写请求拒绝', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `localhost:${port}`;
    const crossSite = await send(port, '/api-v2/exec', {
      method: 'POST',
      headers: { Host: host, Origin: `http://${host}`, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    });
    assert.equal(crossSite.status, 403);
    assert.match(crossSite.body, /cross-site/);

    const simpleRequest = await send(port, '/api-v2/exec', {
      method: 'POST',
      headers: { Host: host, 'Sec-Fetch-Mode': 'no-cors', 'Content-Type': 'application/json' },
    });
    assert.equal(simpleRequest.status, 403);
    assert.match(simpleRequest.body, /simple-request/);

    const preflight = await send(port, '/api-v2/exec', {
      method: 'OPTIONS',
      headers: { Host: host, Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(preflight.status, 403);
  } finally {
    await close();
  }
});

test('无 Origin 的写请求无论 Content-Type 均拒绝', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `localhost:${port}`;
    for (const contentType of [undefined, 'application/json', 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
      const headers = { Host: host };
      if (contentType) headers['Content-Type'] = contentType;
      const res = await send(port, '/api-v2/exec', { method: 'POST', headers });
      assert.equal(res.status, 403, String(contentType));
      assert.match(res.body, /missing-origin/);
    }
  } finally {
    await close();
  }
});

test('预览使用通配符 CORS 以支持 sandbox HTML 相对 fetch', () => {
  assert.deepEqual(previewCorsHeaders(), { 'Access-Control-Allow-Origin': '*' });
});

test('更新检查路径属于本地 API 边界', () => {
  assert.equal(isApiPath('/api-update/check'), true);
  assert.equal(isApiPath('/api-update'), true);
  assert.equal(isApiPath('/api-updater/check'), false);
});

test('预览：保留跨源 GET/HEAD，支持 sandbox HTML 相对 fetch', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `localhost:${port}`;
    for (const headers of [
      { Host: host, 'Sec-Fetch-Site': 'same-origin' },
      { Host: host, 'Sec-Fetch-Site': 'none' },
      { Host: host },
      {
        Host: host,
        Origin: 'null',
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
      },
      {
        Host: host,
        Origin: 'https://external.example',
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
      },
    ]) {
      const res = await send(port, '/api-v2/preview/session-1/data.json', { headers });
      assert.equal(res.status, 200, JSON.stringify(headers));
    }

    const head = await send(port, '/api-v2/preview/session-1/data.json', {
      method: 'HEAD',
      headers: { Host: host, Origin: 'null', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' },
    });
    assert.equal(head.status, 200);

    const write = await send(port, '/api-v2/preview/session-1/data.json', {
      method: 'POST',
      headers: { Host: host, Origin: 'null', 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    });
    assert.equal(write.status, 403);
    assert.match(write.body, /cross-site/);
  } finally {
    await close();
  }
});

test('预览例外不放宽其他 API 的 cross-site 拦截', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `localhost:${port}`;
    for (const path of ['/api-v2/file_read', '/api-v3/records/list']) {
      const res = await send(port, path, {
        headers: {
          Host: host,
          Origin: 'null',
          'Sec-Fetch-Site': 'cross-site',
          'Sec-Fetch-Mode': 'cors',
        },
      });
      assert.equal(res.status, 403, path);
      assert.match(res.body, /cross-site/);
    }
  } finally {
    await close();
  }
});

test('GitHub 设备授权代理同样受边界保护', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `localhost:${port}`;
    const missingOrigin = await send(port, '/api-github/device/code', {
      method: 'POST',
      headers: { Host: host, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors' },
    });
    assert.equal(missingOrigin.status, 403);
    assert.match(missingOrigin.body, /missing-origin/);

    const crossSite = await send(port, '/api-github/device/token', {
      method: 'POST',
      headers: { Host: host, Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' },
    });
    assert.equal(crossSite.status, 403);
    assert.match(crossSite.body, /cross-site/);

    const sameOrigin = await send(port, '/api-github/device/code', {
      method: 'POST',
      headers: { Host: host, Origin: `http://${host}`, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors' },
    });
    assert.equal(sameOrigin.status, 200);
  } finally {
    await close();
  }
});

test('非 /api 路径与安全方法不受边界影响', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const page = await send(port, '/index.html', { headers: { Host: 'evil.example' } });
    assert.equal(page.status, 200);
    const lookalike = await send(port, '/apiary', { headers: { Host: 'evil.example' } });
    assert.equal(lookalike.status, 200);
    const read = await send(port, '/api-v3/records/list', { headers: { Host: `localhost:${port}`, 'Sec-Fetch-Site': 'same-origin' } });
    assert.equal(read.status, 200);
    const head = await send(port, '/api-v2/lan-address', { method: 'HEAD', headers: { Host: `localhost:${port}` } });
    assert.equal(head.status, 200);
  } finally {
    await close();
  }
});
