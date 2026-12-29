import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = new URL('..', import.meta.url).pathname;
const port = 21000 + Math.floor(Math.random() * 1000);
const token = `test-token-${process.pid}`;
const dataDir = mkdtempSync(join(tmpdir(), 'tavern-harness-raw-log-'));
const dbPath = join(dataDir, 'tavern-harness.sqlite');
const legacyRequest = (i) => `request-${i}-${'r'.repeat(1000)}`;
const legacyResponse = (i) => `response-${i}-${'x'.repeat(5000)}`;

// 模拟升级前的库：raw 日志仍内联在 messages 行里，且没有迁移标记。
const pre = new DatabaseSync(dbPath);
pre.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE app_records (
    collection TEXT NOT NULL,
    record_key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (collection, record_key)
  );
  CREATE TABLE record_sequences (
    collection TEXT PRIMARY KEY,
    next_id INTEGER NOT NULL
  );
  CREATE TABLE service_state (
    state_key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  );
`);
const insertMessage = pre.prepare(`
  INSERT INTO app_records (collection, record_key, value_json, updated_at)
  VALUES ('messages', ?, ?, ?)
`);
for (let i = 1; i <= 60; i += 1) {
  const hasLegacyRaw = i <= 55;
  insertMessage.run(
    String(i),
    JSON.stringify({
      id: i,
      sessionId: hasLegacyRaw ? 7 : 8,
      role: i % 2 === 0 ? 'user' : 'assistant',
      timestamp: 1000 + i,
      content: `message-${i}`,
      rawRequestBody: hasLegacyRaw ? legacyRequest(i) : null,
      rawResponseBody: hasLegacyRaw ? legacyResponse(i) : null,
      rawLogAvailable: hasLegacyRaw,
    }),
    1000 + i,
  );
}
pre.close();

const server = spawn(process.execPath, ['persistence-server.mjs', String(port)], {
  cwd: root,
  stdio: 'ignore',
  env: {
    ...process.env,
    NODE_ENV: 'test',
    PERSISTENCE_SERVICE_TOKEN: token,
    TAVERN_HARNESS_DATA_DIR: dataDir,
  },
});

async function request(path, body = {}, method = 'POST') {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Persistence-Service-Token': token,
    },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

function readMigratedState() {
  const inspector = new DatabaseSync(dbPath, { readOnly: true });
  try {
    inspector.exec('PRAGMA busy_timeout = 2000');
    const marker = inspector.prepare('SELECT value_json FROM service_state WHERE state_key = ?')
      .get('message_raw_log_migration_v1');
    if (!marker || JSON.parse(marker.value_json).done !== true) return null;
    const message = JSON.parse(
      inspector.prepare("SELECT value_json FROM app_records WHERE collection = 'messages' AND record_key = '1'").get().value_json,
    );
    const plan = inspector.prepare(`
      EXPLAIN QUERY PLAN
      SELECT record_key, value_json, updated_at
      FROM app_records
      WHERE collection = ? AND json_extract(value_json, '$.sessionId') = ?
    `).all('messages', 7).map((row) => row.detail).join('\n');
    const indexNames = inspector.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'app_records'")
      .all().map((row) => row.name);
    const rawCount = inspector.prepare('SELECT COUNT(*) AS n FROM message_raw_logs').get().n;
    return { message, plan, indexNames, rawCount };
  } finally {
    inspector.close();
  }
}

async function waitForMigration() {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    try {
      const state = readMigratedState();
      if (state) return state;
    } catch {
      // 服务端可能正在写入同一 WAL；短暂重试即可。
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('legacy raw log migration did not complete');
}

try {
  let health;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      health = await request('/health', {}, 'GET');
      if (health.status === 200) break;
    } catch {
      health = undefined;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  assert.equal(health?.status, 200, 'persistence service must start');

  const migrated = await waitForMigration();
  assert.equal(migrated.message.rawRequestBody, null, 'migrated message must not keep request raw inline');
  assert.equal(migrated.message.rawResponseBody, null, 'migrated message must not keep response raw inline');
  assert.equal('rawLogAvailable' in migrated.message, false, 'raw availability must be derived on read');
  assert.equal(migrated.rawCount, 55, 'every legacy raw log must move to the compressed table');
  assert.ok(migrated.indexNames.includes('idx_messages_session_timestamp'), 'session index must be created');
  assert.match(migrated.plan, /idx_messages_session_timestamp/, 'session lookup must use the expression index');

  const clientId = 'migration-test-client';
  assert.equal((await request('/lock/acquire', { clientId })).status, 200);

  const listed = await request('/records/list-by-field', { collection: 'messages', field: 'sessionId', value: 7 });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.records.length, 55);
  const first = listed.body.records.find((record) => record.key === '1').value;
  assert.equal(first.rawLogAvailable, true);
  assert.equal(first.rawRequestBody, null);
  assert.equal(first.rawResponseBody, null);

  const fetched = await request('/records/get', { collection: 'messages', key: '1' });
  assert.equal(fetched.body.record.value.rawLogAvailable, true);
  assert.equal(fetched.body.record.value.rawRequestBody, null);

  const raw = await request('/records/message-raw-log', { collection: 'messages', key: '1' });
  assert.deepEqual(raw.body.rawLog, {
    rawRequestBody: legacyRequest(1),
    rawResponseBody: legacyResponse(1),
  });

  // 读接口不携带 raw 字段；随后编辑消息时必须保留独立存储的原文。
  const edited = await request('/records/put', {
    clientId,
    collection: 'messages',
    key: '1',
    value: { id: 1, sessionId: 7, timestamp: 1001, content: 'edited' },
  });
  assert.equal(edited.status, 200);
  assert.deepEqual((await request('/records/message-raw-log', { collection: 'messages', key: '1' })).body.rawLog, {
    rawRequestBody: legacyRequest(1),
    rawResponseBody: legacyResponse(1),
  });

  // 新写入也必须进入压缩表，而不是回退到消息行。
  assert.equal((await request('/records/put', {
    clientId,
    collection: 'messages',
    key: '100',
    value: {
      id: 100,
      sessionId: 8,
      content: 'fresh',
      rawRequestBody: 'fresh-request',
      rawResponseBody: 'fresh-response',
    },
  })).status, 200);
  assert.deepEqual((await request('/records/message-raw-log', { collection: 'messages', key: '100' })).body.rawLog, {
    rawRequestBody: 'fresh-request',
    rawResponseBody: 'fresh-response',
  });

  assert.equal((await request('/records/delete', { clientId, collection: 'messages', key: '1' })).status, 200);
  assert.equal((await request('/records/message-raw-log', { collection: 'messages', key: '1' })).body.rawLog, null);

  assert.equal((await request('/records/clear', { clientId, collection: 'messages' })).status, 200);
  assert.equal((await request('/records/message-raw-log', { collection: 'messages', key: '2' })).body.rawLog, null);
} finally {
  const exited = server.exitCode != null || server.signalCode != null
    ? Promise.resolve()
    : new Promise((resolve) => server.once('exit', resolve));
  server.kill('SIGTERM');
  await exited;
  rmSync(dataDir, { recursive: true, force: true });
}
