import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, preview } from 'vite';

// Vite dev / preview still get the same local-service middlewares after the
// extraction into server/local-service (vite-plugin.mjs is only a thin adapter).
const root = fileURLToPath(new URL('..', import.meta.url));
const dataDir = mkdtempSync(join(tmpdir(), 'tavern-harness-vite-adapter-'));
process.env.TAVERN_HARNESS_DATA_DIR = dataDir;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'string' ? 0 : address.port;
      server.close(() => resolve(port));
    });
  });
}

async function assertLocalServiceWired(baseUrl) {
  const lan = await fetch(`${baseUrl}/api-v2/lan-address`);
  assert.equal(lan.status, 200, 'Vite adapter must expose the LAN address endpoint');
  assert.match((await lan.json()).url ?? '', /^http:\/\//);

  const post = await fetch(`${baseUrl}/api-v3/lock/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ clientId: 'vite-adapter-test' }),
  });
  assert.equal(post.status, 200, 'Vite adapter must proxy persistence requests');
  assert.deepEqual((await post.json()).lock, { writable: false, held: false });

  const blocked = await fetch(`${baseUrl}/api-v3/lock/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'vite-adapter-test' }),
  });
  assert.equal(blocked.status, 403, 'Vite adapter must keep the API boundary in front of persistence');
}

let devServer;
let previewServer;
try {
  devServer = await createServer({
    root,
    logLevel: 'error',
    server: { host: '127.0.0.1', port: await freePort(), strictPort: true },
  });
  await devServer.listen();
  const devAddress = devServer.httpServer?.address();
  assert.ok(devAddress && typeof devAddress !== 'string');
  await assertLocalServiceWired(`http://127.0.0.1:${devAddress.port}`);
  await devServer.close();
  devServer = undefined;

  previewServer = await preview({
    root,
    logLevel: 'error',
    preview: { host: '127.0.0.1', port: await freePort(), strictPort: true, open: false },
  });
  const previewAddress = previewServer.httpServer.address();
  assert.ok(previewAddress && typeof previewAddress !== 'string');
  await assertLocalServiceWired(`http://127.0.0.1:${previewAddress.port}`);
  await previewServer.close();
  previewServer = undefined;
} finally {
  await devServer?.close();
  await previewServer?.close();
  rmSync(dataDir, { recursive: true, force: true });
}
