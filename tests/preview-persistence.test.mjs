import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const port = 21000 + Math.floor(Math.random() * 1000);
const baseUrl = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), 'tavern-harness-preview-'));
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
const server = spawn('npm', ['run', 'preview', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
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
  assert.equal(response?.status, 200, 'vite preview must proxy persistence requests');
  assert.deepEqual((await response.json()).lock, { writable: false, held: false });

  const lanAddress = await fetch(`${baseUrl}/api-v2/lan-address`);
  assert.equal(lanAddress.status, 200, 'vite preview must expose the LAN address used by the QR code');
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
  assert.equal(proxiedModels.status, 200, 'vite preview must register the model-provider proxy');
  assert.deepEqual(await proxiedModels.json(), { data: [] });

  const workspaceResponse = await fetch(`${baseUrl}/api-v2/file_list`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify({ session: 'preview-test-session' }),
  });
  assert.equal(workspaceResponse.status, 200, 'vite preview must register the local workspace proxy');
  assert.equal((await workspaceResponse.json()).ok, true);
} finally {
  server.kill('SIGTERM');
  modelProvider.close();
  rmSync(dataDir, { recursive: true, force: true });
}
