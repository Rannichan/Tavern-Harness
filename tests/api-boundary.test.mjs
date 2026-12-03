import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  createApiBoundary,
  evaluateBoundary,
  parseAllowedHosts,
  parsePreviewOrigin,
  previewCorsHeaders,
} from '../src/core/apiBoundary.ts';

const DEFAULT_OPTIONS = { allowedHosts: [], previewOrigin: null };

/** 起一个只挂边界中间件的服务：放行时回 200，拦截时回 403。 */
async function startServer(options) {
  const boundary = createApiBoundary(options);
  const server = http.createServer((req, res) => {
    boundary(req, res, () => {
      res.writeHead(200, { 'Content-Type': 'application/json', ...previewCorsHeaders(req.headers.origin, options.previewOrigin) });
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

  const withDomain = { allowedHosts: parseAllowedHosts('evil.example, tavern-box.local'), previewOrigin: null };
  for (const host of ['evil.example', 'tavern-box.local:5173']) {
    assert.ok(evaluateBoundary({ ...base, headers: { host } }, withDomain).ok, host);
  }
  for (const host of ['other.example:5173', 'localhost.evil.example:5173', 'tavern-box.local.evil.example:5173']) {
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

test('Content-Type：本机脚本无 Origin 时必须提交 JSON', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `localhost:${port}`;
    const json = await send(port, '/api-v2/exec', {
      method: 'POST',
      headers: { Host: host, 'Content-Type': 'application/json; charset=utf-8' },
    });
    assert.equal(json.status, 200);

    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
      const res = await send(port, '/api-v2/exec', { method: 'POST', headers: { Host: host, 'Content-Type': contentType } });
      assert.equal(res.status, 403, contentType);
      assert.match(res.body, /content-type/);
    }
  } finally {
    await close();
  }
});

test('预览：同源与地址栏直开放行，外部站点默认拒绝', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `localhost:${port}`;
    for (const headers of [
      { Host: host, 'Sec-Fetch-Site': 'same-origin' },
      { Host: host, 'Sec-Fetch-Site': 'none' },
      { Host: host },
    ]) {
      const res = await send(port, '/api-v2/preview/session-1/a.png', { headers });
      assert.equal(res.status, 200, JSON.stringify(headers));
    }

    const crossSite = await send(port, '/api-v2/preview/session-1/a.png', {
      headers: { Host: host, Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(crossSite.status, 403);

    const noReferer = await send(port, '/api-v2/preview/session-1/a.png', {
      headers: { Host: host, 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(noReferer.status, 403);

    // sandbox 技能 HTML 变为 opaque origin，加载同站子资源时靠 Referer 识别
    const sandboxed = await send(port, '/api-v2/preview/session-1/a.png', {
      headers: { Host: host, Referer: `http://${host}/api-v2/preview/session-1/page.html`, 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(sandboxed.status, 200);
    assert.equal(sandboxed.headers['access-control-allow-origin'], undefined);
  } finally {
    await close();
  }
});

test('预览：sandbox 页面的图片/样式/脚本按 no-cors 子资源放行，文档导航仍拒绝', async () => {
  const { port, close } = await startServer(DEFAULT_OPTIONS);
  try {
    const host = `localhost:${port}`;
    // 这是浏览器从 opaque origin 的技能页面加载自己资源时真实发出的组合：
    // 没有 Referer，Fetch Metadata 只能报 cross-site
    for (const dest of ['image', 'imageset', 'style', 'script', 'font']) {
      const res = await send(port, '/api-v2/preview/session-1/a.png', {
        headers: { Host: host, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': dest },
      });
      assert.equal(res.status, 200, dest);
      assert.equal(res.headers['access-control-allow-origin'], undefined, dest);
    }

    // 文档 / iframe / object 导航不在此列：外部站点不能把预览当页面嵌进来
    for (const dest of ['document', 'iframe', 'embed', 'object']) {
      const res = await send(port, '/api-v2/preview/session-1/page.html', {
        headers: { Host: host, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': dest },
      });
      assert.equal(res.status, 403, dest);
    }

    // CORS 读取要显式配置来源，no-cors 子资源豁免不能顺带放开它
    const corsRead = await send(port, '/api-v2/preview/session-1/data.json', {
      headers: { Host: host, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' },
    });
    assert.equal(corsRead.status, 403);

    // 非预览路径不享受子资源豁免
    const elsewhere = await send(port, '/api-v2/file_read', {
      method: 'POST',
      headers: {
        Host: host,
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'no-cors',
        'Sec-Fetch-Dest': 'image',
        'Content-Type': 'application/json',
      },
    });
    assert.equal(elsewhere.status, 403);
  } finally {
    await close();
  }
});

test('预览：显式配置来源后仅该来源可跨源读取，并只对它回 ACAO', async () => {
  const options = { allowedHosts: [], previewOrigin: parsePreviewOrigin('https://guest.example') };
  const { port, close } = await startServer(options);
  try {
    const host = `localhost:${port}`;
    const allowed = await send(port, '/api-v2/preview/session-1/a.png', {
      headers: { Host: host, Origin: 'https://guest.example', 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers['access-control-allow-origin'], 'https://guest.example');
    assert.match(String(allowed.headers.vary), /Origin/);

    const blocked = await send(port, '/api-v2/preview/session-1/a.png', {
      headers: { Host: host, Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(blocked.status, 403);

    const sameOrigin = await send(port, '/api-v2/preview/session-1/a.png', { headers: { Host: host, 'Sec-Fetch-Site': 'same-origin' } });
    assert.equal(sameOrigin.status, 200);
    assert.equal(sameOrigin.headers['access-control-allow-origin'], undefined);

    for (const raw of ['*', 'https://user:pass@guest.example', 'ftp://guest.example', 'guest.example']) {
      assert.equal(parsePreviewOrigin(raw), null, raw);
    }
    assert.equal(parsePreviewOrigin('https://guest.example/'), 'https://guest.example');
    assert.equal(parsePreviewOrigin(' https://guest.example/path '), 'https://guest.example');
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
