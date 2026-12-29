import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startPersistenceServer } from '../persistence-server.mjs';

const token = `storage-test-token-${process.pid}`;
const tempDirs = [];
let server = null;

function createRequest(baseUrl, serviceToken) {
  return async (path, body = {}) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Persistence-Service-Token': serviceToken,
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

try {
  const dataDir = mkdtempSync(join(tmpdir(), 'tavern-harness-storage-'));
  tempDirs.push(dataDir);
  // 数据目录中的非数据库文件（技能、工作区等）必须计入“其他应用文件”。
  writeFileSync(join(dataDir, 'workspace.bin'), Buffer.alloc(12_345, 7));
  server = await startPersistenceServer({
    port: 0,
    dataDir,
    serviceToken: token,
    env: process.env,
  });
  const request = createRequest(`http://127.0.0.1:${server.port}`, token);
  const clientId = 'storage-test-browser';
  assert.equal((await request('/lock/acquire', { clientId })).status, 200);

  const rawRequestBody = randomBytes(90_000).toString('hex');
  const rawResponseBody = randomBytes(120_000).toString('hex');
  for (let i = 1; i <= 3; i += 1) {
    const saved = await request('/records/put', {
      clientId,
      collection: 'messages',
      key: String(i),
      value: {
        id: i,
        sessionId: 1,
        role: i % 2 === 0 ? 'user' : 'assistant',
        timestamp: i,
        content: `message-${i}`,
        rawRequestBody,
        rawResponseBody,
      },
    });
    assert.equal(saved.status, 200);
  }
  assert.equal((await request('/records/put', {
    clientId,
    collection: 'settings',
    key: '1',
    value: { themeMode: 'dark' },
  })).status, 200);

  const initialUsageResponse = await request('/storage/usage', { clientId });
  assert.equal(initialUsageResponse.status, 200);
  const initialUsage = initialUsageResponse.body.usage;
  assert.equal(initialUsage.rawLogCount, 3);
  assert.ok(initialUsage.rawLogBytes > 0, 'raw log pages must count toward storage usage');
  assert.ok(initialUsage.otherBytes > 0, 'non-log records must remain visible in the breakdown');
  assert.equal(initialUsage.rawLogBytes + initialUsage.otherBytes, initialUsage.totalBytes);
  assert.ok(initialUsage.databaseBytes >= initialUsage.totalBytes, 'database file must include live pages');
  assert.ok(initialUsage.filesBytes >= 12_345, 'non-database app files must be measured');
  assert.equal(
    initialUsage.measuredBytes,
    initialUsage.databaseBytes + initialUsage.filesBytes,
    'measured total must equal database files plus other app files',
  );

  // 非写入方不能清理日志，且请求失败时日志必须保持完整。
  const denied = await request('/storage/clear-raw-logs', { clientId: 'another-browser' });
  assert.equal(denied.status, 423);
  assert.equal((await request('/storage/usage', { clientId })).body.usage.rawLogCount, 3);
  assert.deepEqual((await request('/records/message-raw-log', { collection: 'messages', key: '1' })).body.rawLog, {
    rawRequestBody,
    rawResponseBody,
  });

  const clearedResponse = await request('/storage/clear-raw-logs', { clientId });
  assert.equal(clearedResponse.status, 200);
  assert.equal(clearedResponse.body.clearedLogs, 3);
  assert.ok(clearedResponse.body.freedBytes > 0, 'cleanup must report reclaimed database pages');
  assert.equal(clearedResponse.body.usage.rawLogCount, 0);
  assert.equal(clearedResponse.body.usage.rawLogBytes, 0);
  assert.ok(clearedResponse.body.usage.otherBytes > 0, 'message and settings data must be preserved');
  assert.ok(clearedResponse.body.usage.totalBytes < initialUsage.totalBytes);

  const messageAfterClear = (await request('/records/get', { clientId, collection: 'messages', key: '1' })).body.record.value;
  assert.equal(messageAfterClear.content, 'message-1');
  assert.equal(messageAfterClear.rawRequestBody, null);
  assert.equal(messageAfterClear.rawResponseBody, null);
  assert.equal(messageAfterClear.rawLogAvailable, false);
  assert.equal((await request('/records/message-raw-log', { collection: 'messages', key: '1' })).body.rawLog, null);
  assert.equal((await request('/records/get', { clientId, collection: 'messages', key: '3' })).body.record.value.content, 'message-3');
  assert.equal((await request('/records/get', { clientId, collection: 'settings', key: '1' })).body.record.value.themeMode, 'dark');

  const inspector = new DatabaseSync(server.databasePath, { readOnly: true });
  try {
    const pageSize = inspector.prepare('PRAGMA page_size').get().page_size;
    const pageCount = inspector.prepare('PRAGMA page_count').get().page_count;
    const freelistCount = inspector.prepare('PRAGMA freelist_count').get().freelist_count;
    assert.equal(freelistCount, 0, 'VACUUM must reclaim free pages');
    assert.ok(pageCount * pageSize < initialUsage.totalBytes, 'database must shrink after cleanup');
  } finally {
    inspector.close();
  }

  const repeated = await request('/storage/clear-raw-logs', { clientId });
  assert.equal(repeated.status, 200);
  assert.equal(repeated.body.clearedLogs, 0);
  assert.equal(repeated.body.freedBytes, 0);

  await server.close();
  server = null;

  // 兼容迁移尚未执行的旧数据：内联在 message 行里的原始日志也必须被清理。
  const legacyDir = mkdtempSync(join(tmpdir(), 'tavern-harness-legacy-storage-'));
  tempDirs.push(legacyDir);
  const legacyDatabasePath = join(legacyDir, 'tavern-harness.sqlite');
  const legacyRequest = `legacy-request-${randomBytes(20_000).toString('hex')}`;
  const legacyResponse = `legacy-response-${randomBytes(30_000).toString('hex')}`;
  const legacy = new DatabaseSync(legacyDatabasePath);
  legacy.exec(`
    CREATE TABLE app_records (
      collection TEXT NOT NULL,
      record_key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (collection, record_key)
    );
    CREATE TABLE service_state (
      state_key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    );
  `);
  legacy.prepare('INSERT INTO service_state (state_key, value_json) VALUES (?, ?)').run(
    'message_raw_log_migration_v1',
    JSON.stringify({ done: true, lastKey: '' }),
  );
  legacy.prepare('INSERT INTO app_records (collection, record_key, value_json, updated_at) VALUES (?, ?, ?, ?)').run(
    'messages',
    '1',
    JSON.stringify({
      id: 1,
      sessionId: 1,
      role: 'assistant',
      timestamp: 1,
      content: 'legacy message',
      rawRequestBody: legacyRequest,
      rawResponseBody: legacyResponse,
      rawLogAvailable: true,
    }),
    1,
  );
  legacy.close();

  server = await startPersistenceServer({
    port: 0,
    dataDir: legacyDir,
    serviceToken: token,
    env: process.env,
  });
  const legacyApi = createRequest(`http://127.0.0.1:${server.port}`, token);
  assert.equal((await legacyApi('/lock/acquire', { clientId })).status, 200);
  const legacyUsage = (await legacyApi('/storage/usage', { clientId })).body.usage;
  assert.equal(legacyUsage.rawLogCount, 1);
  assert.ok(legacyUsage.rawLogBytes > 0);
  const legacyCleared = await legacyApi('/storage/clear-raw-logs', { clientId });
  assert.equal(legacyCleared.status, 200);
  assert.equal(legacyCleared.body.clearedLogs, 1);
  assert.equal(legacyCleared.body.usage.rawLogCount, 0);
  assert.equal((await legacyApi('/records/message-raw-log', { collection: 'messages', key: '1' })).body.rawLog, null);
  assert.equal((await legacyApi('/records/get', { clientId, collection: 'messages', key: '1' })).body.record.value.content, 'legacy message');
  const legacyInspector = new DatabaseSync(legacyDatabasePath, { readOnly: true });
  try {
    const stored = JSON.parse(legacyInspector.prepare(
      "SELECT value_json FROM app_records WHERE collection = 'messages' AND record_key = '1'",
    ).get().value_json);
    assert.equal('rawRequestBody' in stored, false);
    assert.equal('rawResponseBody' in stored, false);
    assert.equal('rawLogAvailable' in stored, false);
  } finally {
    legacyInspector.close();
  }

  await server.close();
  server = null;

  // 手动回收空间：VACUUM 只整理数据库，不删除聊天内容或原始日志。
  const vacuumDir = mkdtempSync(join(tmpdir(), 'tavern-harness-vacuum-'));
  tempDirs.push(vacuumDir);
  server = await startPersistenceServer({
    port: 0,
    dataDir: vacuumDir,
    serviceToken: token,
    env: process.env,
    vacuumIdleDelayMs: 60_000,
  });
  const vacuumApi = createRequest(`http://127.0.0.1:${server.port}`, token);
  assert.equal((await vacuumApi('/lock/acquire', { clientId })).status, 200);
  assert.equal((await vacuumApi('/records/put', {
    clientId,
    collection: 'settings',
    key: 'big',
    value: { blob: 'x'.repeat(600_000) },
  })).status, 200);
  assert.equal((await vacuumApi('/records/delete', { clientId, collection: 'settings', key: 'big' })).status, 200);
  assert.equal((await vacuumApi('/storage/vacuum', { clientId: 'another-browser' })).status, 423);
  const reclaimed = await vacuumApi('/storage/vacuum', { clientId });
  assert.equal(reclaimed.status, 200);
  assert.ok(reclaimed.body.freedBytes > 0, 'VACUUM must return unused space to the filesystem');
  assert.equal(reclaimed.body.usage.measuredBytes, reclaimed.body.usage.databaseBytes + reclaimed.body.usage.filesBytes);
  const vacuumInspector = new DatabaseSync(join(vacuumDir, 'tavern-harness.sqlite'), { readOnly: true });
  try {
    assert.equal(vacuumInspector.prepare('PRAGMA freelist_count').get().freelist_count, 0);
  } finally {
    vacuumInspector.close();
  }

  await server.close();
  server = null;

  // 删除记录后会合并短时间内的删除请求并在空闲时自动回收空间。
  const autoVacuumDir = mkdtempSync(join(tmpdir(), 'tavern-harness-auto-vacuum-'));
  tempDirs.push(autoVacuumDir);
  server = await startPersistenceServer({
    port: 0,
    dataDir: autoVacuumDir,
    serviceToken: token,
    env: process.env,
    vacuumIdleDelayMs: 20,
  });
  const autoApi = createRequest(`http://127.0.0.1:${server.port}`, token);
  assert.equal((await autoApi('/lock/acquire', { clientId })).status, 200);
  assert.equal((await autoApi('/records/put', {
    clientId,
    collection: 'settings',
    key: 'big',
    value: { blob: 'y'.repeat(600_000) },
  })).status, 200);
  const sizeWithBigRecord = (await autoApi('/storage/usage', { clientId })).body.usage.databaseBytes;
  assert.equal((await autoApi('/records/delete', { clientId, collection: 'settings', key: 'big' })).status, 200);
  let autoVacuumed = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    const current = (await autoApi('/storage/usage', { clientId })).body.usage;
    if (current.databaseBytes < sizeWithBigRecord) {
      autoVacuumed = true;
      break;
    }
  }
  assert.ok(autoVacuumed, 'deleting records must schedule an idle VACUUM');
} finally {
  if (server) await server.close();
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
}
