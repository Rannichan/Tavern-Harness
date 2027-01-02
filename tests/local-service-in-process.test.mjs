import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalService } from '../server/local-service/local-service.mjs';
import { startLocalServer } from '../server/local-server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'tavern-harness-in-process-'));
}

/** 临时改写环境变量（并让未定义的值在 finally 中恢复为 deleted）。 */
function withEnv(vars) {
  const previous = new Map();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function post(base, path, body) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: new URL(base).origin },
    body: JSON.stringify(body),
  });
}

function hasSpawnedChildren() {
  return (globalThis.__tavernChildRegistry?.children?.size ?? 0) > 0;
}

function prepareDirs(dir) {
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'workspace'), { recursive: true });
}

async function writeStaleWriteLock(dataDir, clientId) {
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(join(dataDir, 'tavern-harness.sqlite'));
  try {
    database.prepare(`
      INSERT INTO service_state (state_key, value_json) VALUES ('write_lock', ?)
      ON CONFLICT(state_key) DO UPDATE SET value_json = excluded.value_json
    `).run(JSON.stringify({ clientId, leaseId: 'stale-lease' }));
  } finally {
    database.close();
  }
}

test('in-process 模式复用持久化与沙箱服务，不拉子进程，close 后数据跨重启仍在', async () => {
  const dir = makeTempDir();
  const restoreEnv = withEnv({
    TAVERN_HARNESS_DATA_DIR: join(dir, 'data'),
    TAVERN_HARNESS_RUNTIME_DIR: dir,
    TAVERN_HARNESS_WORKSPACE: join(dir, 'workspace'),
  });
  let first;
  let second;
  try {
    prepareDirs(dir);
    first = await startLocalServer({ root, host: '127.0.0.1', port: 0, runtime: 'in-process' });
    const base = first.url;
    assert.equal(hasSpawnedChildren(), false, 'in-process must not spawn child processes');
    assert.equal(existsSync(join(dir, '.sandbox-port')), false, 'in-process must not write a sandbox lock file');

    let response = await post(base, 'api-v3/lock/acquire', { clientId: 'in-process-test' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);

    response = await post(base, 'api-v3/records/put', {
      collection: 'settings',
      key: 'probe',
      value: { hello: 'in-process' },
      clientId: 'in-process-test',
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);

    response = await post(base, 'api-v2/file_write', { session: 'in-process-test', path: 'note.txt', content: 'persisted' });
    assert.equal(response.status, 200);
    response = await post(base, 'api-v2/file_read', { session: 'in-process-test', path: 'note.txt' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).content, 'persisted');

    // 普通 Node 上 platform 默认为当前平台，in-process 的 shell 照常可用。
    response = await post(base, 'api-v2/exec', { session: 'in-process-test', script: 'echo in-process-shell' });
    assert.equal(response.status, 200);
    assert.match((await response.json()).output, /in-process-shell/);

    assert.equal(hasSpawnedChildren(), false, 'in-process must not spawn child processes after requests');

    const closing = first.close();
    assert.equal(first.close(), closing, 'close() must be idempotent');
    await closing;
    await assert.rejects(fetch(base + 'api-v2/lan-address'), 'the local HTTP server must be closed');
    first = null;

    second = await startLocalServer({ root, host: '127.0.0.1', port: 0, runtime: 'in-process' });
    response = await post(second.url, 'api-v3/lock/status', { clientId: 'in-process-test' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).lock.held, false, 'close() must clear the persisted write lock');

    response = await post(second.url, 'api-v3/records/list', { collection: 'settings' });
    assert.equal(response.status, 200);
    const records = (await response.json()).records;
    assert.equal(records.length, 1);
    assert.deepEqual(records[0].value, { hello: 'in-process' });

    response = await post(second.url, 'api-v2/file_read', { session: 'in-process-test', path: 'note.txt' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).content, 'persisted');
    assert.equal(hasSpawnedChildren(), false);
  } finally {
    await first?.close();
    await second?.close();
    restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('platform=android 时 in-process 仍可执行 shell（toybox），workspace_open / skills CLI 保持禁用', {
  // IS_WIN is derived from the overridden platform, so a Windows host has no
  // /system/bin or trusted sh to execute in this POSIX-only simulation.
  skip: process.platform === 'win32' ? 'requires POSIX /system/bin and sh' : false,
}, async () => {
  const dir = makeTempDir();
  const restoreEnv = withEnv({
    TAVERN_HARNESS_DATA_DIR: join(dir, 'data'),
    TAVERN_HARNESS_RUNTIME_DIR: dir,
    TAVERN_HARNESS_WORKSPACE: join(dir, 'workspace'),
  });
  let started;
  try {
    prepareDirs(dir);
    started = await startLocalServer({ root, host: '127.0.0.1', port: 0, runtime: 'in-process', platform: 'android' });
    const base = started.url;

    let response = await post(base, 'api-v2/exec', { session: 'android-test', script: 'echo android-shell' });
    assert.equal(response.status, 200);
    let body = await response.json();
    assert.equal(body.ok, true);
    assert.match(body.output, /android-shell/);

    // Android 的 PATH 里没有 `command` 可执行文件：shell 内建必须在服务端实现，
    // 否则脚本（例如探测 `command -v node` 的脚本）会报 `spawn command EACCES`。
    response = await post(base, 'api-v2/exec', { session: 'android-test', script: 'command -v sh' });
    assert.equal(response.status, 200);
    body = await response.json();
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.needConfirm, undefined);
    assert.match(body.output, /sh\s*$/);

    response = await post(base, 'api-v2/workspace_open', { session: 'android-test' });
    assert.equal(response.status, 501);
    body = await response.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, 'workspace_open_unavailable');

    response = await post(base, 'api-v3/skills/install-cli', { clientId: 'android-test', source: 'https://example.invalid/skill' });
    assert.equal(response.status, 501);
    body = await response.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, 'skills_cli_unavailable');

    // 不依赖 child_process 的能力不受影响：文件读写仍可用。
    response = await post(base, 'api-v2/file_write', { session: 'android-test', path: 'note.txt', content: 'still works' });
    assert.equal(response.status, 200);
    response = await post(base, 'api-v2/file_read', { session: 'android-test', path: 'note.txt' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).content, 'still works');
    response = await post(base, 'api-v3/lock/status', { clientId: 'android-test' });
    assert.equal(response.status, 200);
    assert.equal(hasSpawnedChildren(), false);
  } finally {
    await started?.close();
    restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('platform=ios 时 in-process 关闭 shell / workspace_open / skills CLI，文件沙箱仍可用', async () => {
  const dir = makeTempDir();
  const restoreEnv = withEnv({
    TAVERN_HARNESS_DATA_DIR: join(dir, 'data'),
    TAVERN_HARNESS_RUNTIME_DIR: dir,
    TAVERN_HARNESS_WORKSPACE: join(dir, 'workspace'),
  });
  let started;
  try {
    prepareDirs(dir);
    started = await startLocalServer({ root, host: '127.0.0.1', port: 0, runtime: 'in-process', platform: 'ios' });
    const base = started.url;

    // iOS 真机不允许 App 创建子进程：shell 必须在能力层直接拒绝，而不是抛 spawn 错误。
    let response = await post(base, 'api-v2/exec', { session: 'ios-test', script: 'echo ios-shell' });
    assert.equal(response.status, 501);
    let body = await response.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, 'shell_unavailable');

    response = await post(base, 'api-v2/workspace_open', { session: 'ios-test' });
    assert.equal(response.status, 501);
    body = await response.json();
    assert.equal(body.code, 'workspace_open_unavailable');

    response = await post(base, 'api-v3/skills/install-cli', { clientId: 'ios-test', source: 'https://example.invalid/skill' });
    assert.equal(response.status, 501);
    body = await response.json();
    assert.equal(body.code, 'skills_cli_unavailable');

    // 文件沙箱不依赖 child_process，必须继续可用。
    response = await post(base, 'api-v2/file_write', { session: 'ios-test', path: 'note.txt', content: 'ios still works' });
    assert.equal(response.status, 200);
    response = await post(base, 'api-v2/file_read', { session: 'ios-test', path: 'note.txt' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).content, 'ios still works');
    assert.equal(hasSpawnedChildren(), false);
  } finally {
    await started?.close();
    restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('in-process close during startup cancels both services without leaking servers', async () => {
  const dir = makeTempDir();
  const restoreEnv = withEnv({
    TAVERN_HARNESS_DATA_DIR: join(dir, 'data'),
    TAVERN_HARNESS_RUNTIME_DIR: dir,
    TAVERN_HARNESS_WORKSPACE: join(dir, 'workspace'),
  });
  try {
    prepareDirs(dir);
    const service = createLocalService({
      projectRoot: root,
      version: '0.0.0-test',
      runtime: 'in-process',
    });
    const persistenceStarting = service.persistence.ensurePersistence();
    const sandboxStarting = service.sandbox.ensureSandbox();
    const closing = service.close();
    assert.equal(service.close(), closing, 'close() must be idempotent');
    const [persistencePort, sandboxPort] = await Promise.all([persistenceStarting, sandboxStarting, closing]);

    assert.equal(persistencePort, null, 'a close during startup must cancel persistence startup');
    assert.equal(sandboxPort, null, 'a close during startup must cancel sandbox startup');
    assert.equal(hasSpawnedChildren(), false);
  } finally {
    restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Android / iOS startup clears a write lock left by a terminated app process; desktop semantics stay unchanged', async () => {
  const dir = makeTempDir();
  const restoreEnv = withEnv({
    TAVERN_HARNESS_DATA_DIR: join(dir, 'data'),
    TAVERN_HARNESS_RUNTIME_DIR: dir,
    TAVERN_HARNESS_WORKSPACE: join(dir, 'workspace'),
  });
  let initial;
  let desktop;
  let android;
  let ios;
  try {
    prepareDirs(dir);
    // Create the schema, then simulate a writer that vanished without close().
    initial = await startLocalServer({ root, host: '127.0.0.1', port: 0, runtime: 'in-process' });
    const initialized = await post(initial.url, 'api-v3/lock/status', { clientId: 'initializer' });
    assert.equal(initialized.status, 200);
    await initial.close();
    initial = null;
    await writeStaleWriteLock(join(dir, 'data'), 'previous-app-process');

    desktop = await startLocalServer({ root, host: '127.0.0.1', port: 0, runtime: 'in-process' });
    let response = await post(desktop.url, 'api-v3/lock/status', { clientId: 'another-browser' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).lock.held, true, 'desktop keeps the persisted multi-browser lock');
    await desktop.close();
    desktop = null;

    await writeStaleWriteLock(join(dir, 'data'), 'previous-app-process');
    android = await startLocalServer({ root, host: '127.0.0.1', port: 0, runtime: 'in-process', platform: 'android' });
    response = await post(android.url, 'api-v3/lock/status', { clientId: 'previous-app-process' });
    assert.equal(response.status, 200);
    const status = await response.json();
    assert.equal(status.lock.held, false, 'Android starts without a stale lock after force-stop or process death');
    assert.equal(status.lock.writable, false);

    response = await post(android.url, 'api-v3/lock/acquire', { clientId: 'new-app-process' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).lock.writable, true, 'the fresh Android app process can acquire its own lock');

    await android.close();
    android = null;
    await writeStaleWriteLock(join(dir, 'data'), 'previous-ios-process');
    ios = await startLocalServer({ root, host: '127.0.0.1', port: 0, runtime: 'in-process', platform: 'ios' });
    response = await post(ios.url, 'api-v3/lock/status', { clientId: 'previous-ios-process' });
    assert.equal(response.status, 200);
    const iosStatus = await response.json();
    assert.equal(iosStatus.lock.held, false, 'iOS starts without a stale lock after the app is terminated');
    assert.equal(iosStatus.lock.writable, false);

    response = await post(ios.url, 'api-v3/lock/acquire', { clientId: 'new-ios-app-process' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).lock.writable, true, 'the fresh iOS app process can acquire its own lock');
  } finally {
    await initial?.close();
    await desktop?.close();
    await android?.close();
    await ios?.close();
    restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  }
});
