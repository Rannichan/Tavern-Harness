import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocalServer } from '../server/local-server.mjs';
import { createPersistenceProxy } from '../server/local-service/persistence-proxy.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'tavern-harness-lifecycle-'));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

function post(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin },
    body: JSON.stringify(body),
  });
}

test('standalone server close waits for every spawned child process to exit', async () => {
  const runtimeDir = makeTempDir();
  const previousRuntimeDir = process.env.TAVERN_HARNESS_RUNTIME_DIR;
  const previousDataDir = process.env.TAVERN_HARNESS_DATA_DIR;
  process.env.TAVERN_HARNESS_RUNTIME_DIR = runtimeDir;
  process.env.TAVERN_HARNESS_DATA_DIR = runtimeDir;
  let started;
  try {
    started = await startLocalServer({ root, host: '127.0.0.1', port: 0 });
    const base = started.url.replace(/\/$/, '');

    const persistence = await post(`${base}/api-v3/lock/status`, { clientId: 'lifecycle-test' });
    assert.equal(persistence.status, 200);
    const workspace = await post(`${base}/api-v2/file_list`, { session: 'lifecycle-test' });
    assert.equal(workspace.status, 200);

    const registry = globalThis.__tavernChildRegistry;
    const childPids = [...(registry?.children ?? [])].map((child) => child.pid);
    assert.ok(childPids.length > 0, 'the request should have spawned at least one child service');

    const closing = started.close();
    assert.equal(started.close(), closing, 'close() must be idempotent');
    await closing;

    assert.equal(registry.children.size, 0, 'close() must not resolve while child processes are still running');
    for (const pid of childPids) assert.equal(isAlive(pid), false, `child ${pid} survived server.close()`);
  } finally {
    await started?.close();
    if (previousRuntimeDir === undefined) delete process.env.TAVERN_HARNESS_RUNTIME_DIR;
    else process.env.TAVERN_HARNESS_RUNTIME_DIR = previousRuntimeDir;
    if (previousDataDir === undefined) delete process.env.TAVERN_HARNESS_DATA_DIR;
    else process.env.TAVERN_HARNESS_DATA_DIR = previousDataDir;
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('closing during a pending child startup does not spawn a late child', async () => {
  const runtimeDir = makeTempDir();
  const proxy = createPersistenceProxy({
    projectRoot: root,
    env: { ...process.env, TAVERN_HARNESS_DATA_DIR: runtimeDir, TAVERN_HARNESS_RUNTIME_DIR: runtimeDir },
  });
  try {
    const starting = proxy.ensurePersistence();
    const closing = proxy.close();
    assert.equal(proxy.close(), closing, 'close() must be idempotent');
    const [port] = await Promise.all([starting, closing]);

    assert.equal(port, null, 'a close during startup must cancel the startup');
    assert.equal(globalThis.__tavernChildRegistry?.children.size ?? 0, 0, 'no child may be spawned after close');
  } finally {
    await proxy.close();
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});
