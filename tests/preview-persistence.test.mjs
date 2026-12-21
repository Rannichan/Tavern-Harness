import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const port = 21000 + Math.floor(Math.random() * 1000);
const baseUrl = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), 'tavern-harness-preview-'));
const distDir = mkdtempSync(join(tmpdir(), 'tavern-harness-dist-'));
mkdirSync(join(distDir, 'assets'));
writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>tavern preview fixture</body></html>');
writeFileSync(join(distDir, 'assets', 'app-fixture.js'), 'console.log("fixture");');
const secretName = `tavern-secret-${basename(distDir)}.txt`;
const secretPath = join(dirname(distDir), secretName);
writeFileSync(secretPath, 'not-for-the-browser');

function rawGet(path) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.once('error', reject);
    req.end();
  });
}
const modelProvider = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ data: [] }));
});
await new Promise((resolve, reject) => {
  modelProvider.once('error', reject);
  modelProvider.listen(0, '127.0.0.1', resolve);
});
const modelProviderAddress = modelProvider.address();
assert.ok(modelProviderAddress && typeof modelProviderAddress !== 'string');
const server = spawn('npm', ['run', 'preview', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--dist', distDir], {
  cwd: root,
  stdio: 'ignore',
  env: { ...process.env, TAVERN_HARNESS_DATA_DIR: dataDir },
});

function post(headers = {}) {
  return fetch(`${baseUrl}/api-v3/lock/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ clientId: 'preview-test' }),
  });
}

try {
  let response;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      // Same-origin without Sec-Fetch-Site: covered because some mobile
      // browsers omit fetch metadata for same-origin requests.
      response = await post({ Origin: baseUrl });
      if (response.status !== 404) break;
    } catch {
      // Preview server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(response?.status, 200, 'the standalone preview server must proxy persistence requests');
  assert.deepEqual((await response.json()).lock, { writable: false, held: false });

  const lanAddress = await fetch(`${baseUrl}/api-v2/lan-address`);
  assert.equal(lanAddress.status, 200, 'the standalone preview server must expose the LAN address used by the QR code');
  const { url: lanUrl } = await lanAddress.json();
  assert.match(lanUrl, new RegExp(`^http://(?!127\\.0\\.0\\.1)[^:]+:${port}/$`));

  // Negative cases: the proxy must keep rejecting non-browser / cross-site
  // callers even though Sec-Fetch-Site is now optional.
  const missingOrigin = await post();
  assert.equal(missingOrigin.status, 403, 'requests without Origin must be rejected');

  const crossOrigin = await post({ Origin: 'http://evil.example' });
  assert.equal(crossOrigin.status, 403, 'requests with a foreign Origin must be rejected');

  const crossSite = await post({ Origin: baseUrl, 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(crossSite.status, 403, 'cross-site fetch metadata must be rejected');

  const sameOrigin = await post({ Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(sameOrigin.status, 200, 'explicit same-origin fetch metadata must be accepted');

  const proxiedModels = await fetch(`${baseUrl}/api/127.0.0.1:${modelProviderAddress.port}/v1/models`, {
    headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
  });
  assert.equal(proxiedModels.status, 200, 'the standalone preview server must register the model-provider proxy');
  assert.deepEqual(await proxiedModels.json(), { data: [] });

  const workspaceResponse = await fetch(`${baseUrl}/api-v2/file_list`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify({ session: 'preview-test-session' }),
  });
  assert.equal(workspaceResponse.status, 200, 'the standalone preview server must register the local workspace proxy');
  assert.equal((await workspaceResponse.json()).ok, true);

  // The standalone server (npm run preview -> server/local-server.mjs) also serves
  // the built web app without Vite: HTML, hashed assets, SPA fallback and 404s.
  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type') ?? '', /^text\/html/);
  assert.match(await home.text(), /tavern preview fixture/);

  const asset = await fetch(`${baseUrl}/assets/app-fixture.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') ?? '', /^text\/javascript/);
  assert.match(asset.headers.get('cache-control') ?? '', /immutable/);
  assert.equal(await asset.text(), 'console.log("fixture");');

  const spaRoute = await fetch(`${baseUrl}/some/session/view`);
  assert.equal(spaRoute.status, 200);
  assert.match(await spaRoute.text(), /tavern preview fixture/);

  const missingAsset = await fetch(`${baseUrl}/assets/missing.js`);
  assert.equal(missingAsset.status, 404);
  const missingApi = await fetch(`${baseUrl}/api-v9/not-a-route`);
  assert.equal(missingApi.status, 404, 'unknown API routes must not fall back to index.html');
  assert.match(missingApi.headers.get('content-type') ?? '', /^application\/json/);
  assert.equal((await missingApi.json()).ok, false);

  // Encoded traversal out of dist/ must not be served either.
  const traversal = await rawGet(`/..%2f${encodeURIComponent(secretName)}`);
  assert.equal(traversal, 404, 'static server must not serve files outside dist/');

  const head = await fetch(`${baseUrl}/assets/app-fixture.js`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const wrongMethod = await fetch(`${baseUrl}/`, { method: 'POST' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'GET, HEAD');
} finally {
  server.kill('SIGTERM');
  modelProvider.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(distDir, { recursive: true, force: true });
  rmSync(secretPath, { force: true });
}
