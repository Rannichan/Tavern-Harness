#!/usr/bin/env node
// Server-side SQLite persistence service. It is intentionally reachable only
// through Vite's same-origin proxy; this process itself listens on loopback.

import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { brotliCompressSync, constants as zlibConstants, gunzipSync, gzipSync } from 'node:zlib';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeBailianAudioUrl } from './voice-server.mjs';
import { parseSkillMarkdown } from './server/skills/validator.mjs';
import {
  consumeInspection,
  inspectSkillSource,
  prepareSkillInstall,
  readInstalledSkillMarkdown,
  removeInstalledSkill,
  rollbackPreparedInstall,
} from './server/skills/installer.mjs';
import { scanStandardSkills } from './server/skills/standard.mjs';
import { installSkillWithCli, removeSkillWithCli } from './server/skills/cliInstaller.mjs';
import { fileURLToPath } from 'node:url';

function resolveWorkspaceRoot(env, platform) {
  const configured = env.TAVERN_HARNESS_WORKSPACE?.trim();
  if (configured && isAbsolute(configured)) return resolve(configured);
  if (platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Tavern Harness', 'sandbox_workspace');
  }
  if (platform === 'win32') {
    return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Tavern Harness', 'sandbox_workspace');
  }
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'tavern-harness', 'sandbox_workspace');
}

function isPathInside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * 启动持久化 HTTP 服务（子进程模式与 in-process 模式共用）。
 *
 * 默认从环境变量读取 PERSISTENCE_SERVICE_TOKEN 与 TAVERN_HARNESS_DATA_DIR，
 * 通过 options 可覆盖（in-process 模式传入随机端口与 token）。
 * 返回的 close() 可重复调用：清除写锁、关闭数据库，并等待 HTTP server 关闭。
 */
export async function startPersistenceServer(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;

  const PORT = Number(options.port ?? env.PERSISTENCE_PORT ?? 17892);
  // 记录读写（图片/附件）走大上限；锁和健康检查的请求体很小，单独收紧。
  const MAX_RECORD_BODY_BYTES = 30 * 1024 * 1024;
  const MAX_SKILL_BODY_BYTES = 140 * 1024 * 1024;
  const MAX_CONTROL_BODY_BYTES = 1024 * 1024;
  const SERVICE_TOKEN = options.serviceToken ?? env.PERSISTENCE_SERVICE_TOKEN;
  if (!SERVICE_TOKEN) {
    throw new Error('[persistence-service] missing PERSISTENCE_SERVICE_TOKEN');
  }
  // Android / iOS 的 Node 运行时随 App 进程生死：没有桌面端可用的 CLI / npx，
  // 也没有多浏览器共享服务的场景。移动端统一按平台能力关闭对应功能。
  const isMobilePlatform = platform === 'android' || platform === 'ios';
  const capabilities = {
    skillsCli: !isMobilePlatform,
    ...(options.capabilities ?? {}),
  };

  const dataDir = resolve(options.dataDir ?? (env.TAVERN_HARNESS_DATA_DIR || join(homedir(), '.tavern-harness')));
  mkdirSync(dataDir, { recursive: true });
  // 统计口径与 sandbox-server 的工作区解析保持一致；Android / Electron 会在启动时
  // 传入应用数据根目录，让“其他应用文件”覆盖 Node 项目、工作区、技能等全部数据。
  const appDataRoot = resolve(options.appDataRoot ?? (env.TAVERN_HARNESS_APP_DATA_ROOT || dataDir));
  const workspaceRoot = resolveWorkspaceRoot(env, platform);
  const configuredVacuumDelay = Number(options.vacuumIdleDelayMs ?? env.TAVERN_HARNESS_VACUUM_DELAY_MS);
  const VACUUM_IDLE_DELAY_MS = Number.isFinite(configuredVacuumDelay) && configuredVacuumDelay >= 0
    ? configuredVacuumDelay
    : 5_000;
  const databasePath = join(dataDir, 'tavern-harness.sqlite');
  const database = new DatabaseSync(databasePath);
  database.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS app_records (
    collection TEXT NOT NULL,
    record_key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (collection, record_key)
  );
  CREATE INDEX IF NOT EXISTS idx_app_records_collection ON app_records(collection);
  CREATE TABLE IF NOT EXISTS record_sequences (
    collection TEXT PRIMARY KEY,
    next_id INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS service_state (
    state_key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS message_raw_logs (
    message_key TEXT PRIMARY KEY,
    request_body BLOB,
    response_body BLOB,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_session_timestamp ON app_records (
    collection,
    json_extract(value_json, '$.sessionId'),
    json_extract(value_json, '$.timestamp') DESC,
    CAST(record_key AS INTEGER) DESC
  ) WHERE collection = 'messages';
  CREATE INDEX IF NOT EXISTS idx_context_compressions_session ON app_records (
    collection,
    json_extract(value_json, '$.sessionId')
  ) WHERE collection = 'contextCompressions';
  CREATE INDEX IF NOT EXISTS idx_participants_session ON app_records (
    collection,
    json_extract(value_json, '$.sessionId')
  ) WHERE collection = 'participants';
`);

  const getServiceState = database.prepare('SELECT value_json FROM service_state WHERE state_key = ?');
  const saveServiceState = database.prepare(`
  INSERT INTO service_state (state_key, value_json) VALUES (?, ?)
  ON CONFLICT(state_key) DO UPDATE SET value_json = excluded.value_json
`);
  const deleteServiceState = database.prepare('DELETE FROM service_state WHERE state_key = ?');

  function loadWriteLock() {
    const row = getServiceState.get('write_lock');
    if (!row) return null;
    try {
      const lock = JSON.parse(row.value_json);
      return typeof lock?.clientId === 'string' && typeof lock?.leaseId === 'string' ? lock : null;
    } catch {
      return null;
    }
  }

  let writeLock = loadWriteLock();

  function setWriteLock(lock) {
    writeLock = lock;
    if (lock) saveServiceState.run('write_lock', JSON.stringify(lock));
    else deleteServiceState.run('write_lock');
  }
  // Android / iOS 的 Node 运行时随 App 进程生死，不存在桌面端多个浏览器窗口共享服务的情况。
  // 进程被系统终止或崩溃时不会执行 close()，所以上次进程留下的写锁必须在新进程启动时清理，
  // 否则用户每次重启都会被要求“接管”自己的数据。桌面端保留原有锁语义。
  if (writeLock && isMobilePlatform) {
    setWriteLock(null);
  }

  function json(res, status, body) {
    const payload = Buffer.from(JSON.stringify(body));
    const acceptedEncodings = String(res.req.headers['accept-encoding'] || '').toLowerCase();
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Vary': 'Accept-Encoding',
    };
    let encoded = payload;
    if (payload.length >= 1024 && /\bbr\b/.test(acceptedEncodings)) {
      encoded = brotliCompressSync(payload, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
      });
      headers['Content-Encoding'] = 'br';
    } else if (payload.length >= 1024 && /\bgzip\b/.test(acceptedEncodings)) {
      encoded = gzipSync(payload, { level: 6 });
      headers['Content-Encoding'] = 'gzip';
    }
    headers['Content-Length'] = String(encoded.length);
    res.writeHead(status, headers);
    res.end(encoded);
  }

  function readJson(req, maxBytes) {
    return new Promise((resolveBody, reject) => {
      let raw = '';
      let bytes = 0;
      let tooLarge = false;
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        if (tooLarge) return; // 拒绝后继续排空请求体，但不再累计内存
        bytes += Buffer.byteLength(chunk, 'utf8');
        if (bytes > maxBytes) {
          tooLarge = true;
          const error = new Error('Request body is too large');
          error.status = 413;
          reject(error);
          return;
        }
        raw += chunk;
      });
      req.on('end', () => {
        if (tooLarge) return;
        if (!raw) return resolveBody({});
        try {
          resolveBody(JSON.parse(raw));
        } catch {
          reject(new Error('Invalid JSON request body'));
        }
      });
      req.on('error', reject);
    });
  }

  function tokenMatches(value) {
    if (typeof value !== 'string') return false;
    const expected = Buffer.from(SERVICE_TOKEN);
    const actual = Buffer.from(value);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  function validCollection(value) {
    return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(value);
  }

  function validKey(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 255;
  }

  function validBulkUpdates(value) {
    return Array.isArray(value)
      && value.length <= 10_000
      && value.every((update) => update
        && typeof update === 'object'
        && validKey(update.key)
        && update.changes
        && typeof update.changes === 'object'
        && !Array.isArray(update.changes));
  }

  function lockState(clientId) {
    return {
      writable: Boolean(writeLock && writeLock.clientId === clientId),
      held: Boolean(writeLock),
    };
  }

  function requireWriter(clientId) {
    if (!writeLock || writeLock.clientId !== clientId) {
      const error = new Error(writeLock ? 'Another browser currently holds the write lock' : 'Write lock required');
      error.status = 423;
      throw error;
    }
  }

  const RAW_LOG_GZIP_LEVEL = 4;
  function encodeRawLogText(value) {
    if (typeof value !== 'string' || value.length === 0) return null;
    return gzipSync(Buffer.from(value, 'utf8'), { level: RAW_LOG_GZIP_LEVEL });
  }
  function decodeRawLogText(value) {
    if (value == null) return null;
    try {
      return gunzipSync(value).toString('utf8');
    } catch {
      return null;
    }
  }
  const getStoredRawLog = database.prepare('SELECT request_body, response_body FROM message_raw_logs WHERE message_key = ?');
  const hasStoredRawLog = database.prepare('SELECT 1 AS present FROM message_raw_logs WHERE message_key = ?');
  const saveStoredRawLog = database.prepare(`
  INSERT INTO message_raw_logs (message_key, request_body, response_body, updated_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(message_key) DO UPDATE SET
    request_body = COALESCE(excluded.request_body, message_raw_logs.request_body),
    response_body = COALESCE(excluded.response_body, message_raw_logs.response_body),
    updated_at = excluded.updated_at
`);
  const deleteStoredRawLog = database.prepare('DELETE FROM message_raw_logs WHERE message_key = ?');
  const clearStoredRawLogs = database.prepare('DELETE FROM message_raw_logs');
  const clearLegacyRawLogFields = database.prepare(`
  UPDATE app_records
  SET value_json = json_remove(value_json, '$.rawRequestBody', '$.rawResponseBody', '$.rawLogAvailable')
  WHERE collection = 'messages'
    AND (
      json_extract(value_json, '$.rawRequestBody') IS NOT NULL
      OR json_extract(value_json, '$.rawResponseBody') IS NOT NULL
      OR json_extract(value_json, '$.rawLogAvailable') = 1
    )
`);
  const countStoredRawLogs = database.prepare(`
  SELECT COUNT(*) AS n
  FROM message_raw_logs
  WHERE request_body IS NOT NULL OR response_body IS NOT NULL
`);
  const countLegacyRawLogs = database.prepare(`
  SELECT COUNT(*) AS n
  FROM app_records
  WHERE collection = 'messages'
    AND (json_extract(value_json, '$.rawRequestBody') IS NOT NULL OR json_extract(value_json, '$.rawResponseBody') IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM message_raw_logs WHERE message_key = record_key)
`);
  const sumStoredRawLogBlobBytes = database.prepare(`
  SELECT COALESCE(SUM(COALESCE(LENGTH(request_body), 0) + COALESCE(LENGTH(response_body), 0)), 0) AS bytes
  FROM message_raw_logs
`);
  const sumLegacyRawLogBytes = database.prepare(`
  SELECT COALESCE(SUM(
    COALESCE(LENGTH(CAST(json_extract(value_json, '$.rawRequestBody') AS BLOB)), 0)
    + COALESCE(LENGTH(CAST(json_extract(value_json, '$.rawResponseBody') AS BLOB)), 0)
  ), 0) AS bytes
  FROM app_records
  WHERE collection = 'messages'
    AND (json_extract(value_json, '$.rawRequestBody') IS NOT NULL OR json_extract(value_json, '$.rawResponseBody') IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM message_raw_logs WHERE message_key = record_key)
`);

  function extractMessageRawFields(value) {
    return {
      rawRequestBody: typeof value?.rawRequestBody === 'string' && value.rawRequestBody.length > 0 ? value.rawRequestBody : null,
      rawResponseBody: typeof value?.rawResponseBody === 'string' && value.rawResponseBody.length > 0 ? value.rawResponseBody : null,
    };
  }

  /** 消息主表只保留可枚举字段；原始请求/响应放进独立的压缩表。 */
  function stripMessageRawFields(value) {
    delete value.rawLogAvailable;
    value.rawRequestBody = null;
    value.rawResponseBody = null;
    return value;
  }

  function clientMessageValue(key, value) {
    if (!value || typeof value !== 'object') return value;
    const inlineAvailable = Boolean(value.rawRequestBody || value.rawResponseBody);
    value.rawLogAvailable = inlineAvailable || Boolean(hasStoredRawLog.get(key));
    value.rawRequestBody = null;
    value.rawResponseBody = null;
    return value;
  }

  function saveRecord(collection, key, value) {
    let recordValue = value;
    if (collection === 'messages' && value && typeof value === 'object') {
      const incomingRaw = extractMessageRawFields(value);
      if (incomingRaw.rawRequestBody || incomingRaw.rawResponseBody) {
        saveStoredRawLog.run(
          key,
          encodeRawLogText(incomingRaw.rawRequestBody),
          encodeRawLogText(incomingRaw.rawResponseBody),
          Date.now(),
        );
      } else {
        // 兼容后台迁移完成前的旧行：读取接口只下发 raw 字段为 null 的消息，
        // 后续编辑/流式更新不能把尚未迁走的原文覆盖丢。
        const existing = getRecord.get('messages', key);
        if (existing) {
          try {
            const legacyRaw = extractMessageRawFields(JSON.parse(existing.value_json));
            if ((legacyRaw.rawRequestBody || legacyRaw.rawResponseBody) && !hasStoredRawLog.get(key)) {
              saveStoredRawLog.run(
                key,
                encodeRawLogText(legacyRaw.rawRequestBody),
                encodeRawLogText(legacyRaw.rawResponseBody),
                Date.now(),
              );
            }
          } catch {
            /* malformed legacy row: the normal write below replaces it */
          }
        }
      }
      recordValue = stripMessageRawFields({ ...value });
    }
    database.prepare(`
    INSERT INTO app_records (collection, record_key, value_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(collection, record_key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
  `).run(collection, key, JSON.stringify(recordValue), Date.now());
  }

  const getRecord = database.prepare('SELECT value_json, updated_at FROM app_records WHERE collection = ? AND record_key = ?');
  const listRecords = database.prepare('SELECT record_key, value_json, updated_at FROM app_records WHERE collection = ? ORDER BY record_key');
  const getMessageRawLog = database.prepare(`
  SELECT json_extract(value_json, '$.rawRequestBody') AS raw_request_body,
         json_extract(value_json, '$.rawResponseBody') AS raw_response_body
  FROM app_records
  WHERE collection = 'messages' AND record_key = ?
`);
  const listByJsonFieldStatements = new Map();
  function compareRecordKey(a, b) {
    return a.record_key < b.record_key ? -1 : a.record_key > b.record_key ? 1 : 0;
  }
  /**
   * JSON 字段路径必须写成字面量，SQLite 才能匹配表达式索引（见 schema 中的
   * idx_messages_session_timestamp）。路径为绑定参数时会退化为扫描整个集合。
   * 查询不再依赖 SQL 排序；取回后在 JS 中按 record_key 排序以保持原接口顺序。
   */
  const listRecordsByJsonField = {
    all(collection, fieldOrPath, value) {
      const field = String(fieldOrPath).replace(/^\$\./, '');
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field)) {
        const error = new Error('Invalid record field');
        error.status = 400;
        throw error;
      }
      const cacheKey = `${collection}\u0000${field}`;
      let statement = listByJsonFieldStatements.get(cacheKey);
      if (!statement) {
        statement = database.prepare(`
        SELECT record_key, value_json, updated_at
        FROM app_records
        WHERE collection = ? AND json_extract(value_json, '$.${field}') = ?
        `);
        listByJsonFieldStatements.set(cacheKey, statement);
      }
      return statement.all(collection, value).sort(compareRecordKey);
    },
    get(collection, fieldOrPath, value) {
      return this.all(collection, fieldOrPath, value)[0];
    },
  };
  const listStartupRecords = database.prepare(`
  SELECT collection, record_key, value_json, updated_at
  FROM app_records
  WHERE collection IN ('settings', 'uiState', 'providers', 'voiceProviders', 'imageProviders', 'npcs', 'sessions', 'worldBooks', 'tools', 'skills', 'skillTools', 'achievementUnlocks')
  ORDER BY collection, record_key
`);
  const deleteRecord = database.prepare('DELETE FROM app_records WHERE collection = ? AND record_key = ?');
  const clearCollection = database.prepare('DELETE FROM app_records WHERE collection = ?');
  function bulkUpdateRecords(collection, updates) {
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const { key, changes } of updates) {
        const record = getRecord.get(collection, key);
        if (!record) continue;
        saveRecord(collection, key, { ...JSON.parse(record.value_json), ...changes });
      }
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  const RAW_LOG_MIGRATION_STATE_KEY = 'message_raw_log_migration_v1';
  const RAW_LOG_MIGRATION_BATCH_SIZE = 25;
  const listLegacyMessageBatch = database.prepare(`
  SELECT record_key, value_json
  FROM app_records
  WHERE collection = 'messages' AND record_key > ?
  ORDER BY record_key
  LIMIT ?
`);
  const updateMessageValueJson = database.prepare(`
  UPDATE app_records SET value_json = ?
  WHERE collection = 'messages' AND record_key = ?
`);
  let rawLogMigrationTimer = null;
  let rawLogMigrationStopped = false;
  let vacuumTimer = null;

  function readRawLogMigrationState() {
    const row = getServiceState.get(RAW_LOG_MIGRATION_STATE_KEY);
    if (!row) return { done: false, lastKey: '' };
    try {
      const state = JSON.parse(row.value_json);
      return {
        done: state?.done === true,
        lastKey: typeof state?.lastKey === 'string' ? state.lastKey : '',
      };
    } catch {
      return { done: false, lastKey: '' };
    }
  }

  function saveRawLogMigrationState(state) {
    saveServiceState.run(RAW_LOG_MIGRATION_STATE_KEY, JSON.stringify(state));
  }

  /** 把存量消息行里的 raw 日志搬到独立压缩表，并清空主表字段。分批在事件循环空闲时执行。 */
  function migrateLegacyMessageRawLogBatch() {
    const state = readRawLogMigrationState();
    if (state.done) return { done: true, migrated: 0, scanned: 0 };
    const rows = listLegacyMessageBatch.all(state.lastKey, RAW_LOG_MIGRATION_BATCH_SIZE);
    if (rows.length === 0) {
      saveRawLogMigrationState({ done: true, lastKey: '' });
      return { done: true, migrated: 0, scanned: 0 };
    }
    let migrated = 0;
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        let value;
        try {
          value = JSON.parse(row.value_json);
        } catch {
          continue;
        }
        const legacyRaw = extractMessageRawFields(value);
        if (!legacyRaw.rawRequestBody && !legacyRaw.rawResponseBody) continue;
        if (!hasStoredRawLog.get(row.record_key)) {
          saveStoredRawLog.run(
            row.record_key,
            encodeRawLogText(legacyRaw.rawRequestBody),
            encodeRawLogText(legacyRaw.rawResponseBody),
            Date.now(),
          );
        }
        stripMessageRawFields(value);
        updateMessageValueJson.run(JSON.stringify(value), row.record_key);
        migrated++;
      }
      saveRawLogMigrationState({ done: false, lastKey: rows[rows.length - 1].record_key });
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
    return { done: false, migrated, scanned: rows.length };
  }

  function scheduleRawLogMigration() {
    if (rawLogMigrationStopped || rawLogMigrationTimer != null) return;
    const run = () => {
      rawLogMigrationTimer = null;
      if (rawLogMigrationStopped) return;
      try {
        const result = migrateLegacyMessageRawLogBatch();
        if (result.done) {
          console.log('[persistence-service] legacy raw log migration complete');
          try {
            database.exec('PRAGMA wal_checkpoint(PASSIVE)');
          } catch {
            /* 迁移已完成；checkpoint 失败不应影响服务继续运行 */
          }
          // 迁移只清空了旧行里的 raw 字段，释放的页面仍留在主库文件里；等事件循环
          // 空闲后再 VACUUM，让 Android 等系统统计立即看到空间回落。
          scheduleVacuum();
          return;
        }
        rawLogMigrationTimer = setTimeout(run, 0);
      } catch (error) {
        console.error(
          `[persistence-service] legacy raw log migration failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        rawLogMigrationTimer = setTimeout(run, 5_000);
      }
    };
    rawLogMigrationTimer = setTimeout(run, 0);
  }

  function readFileBytes(path) {
    try {
      const stats = statSync(path);
      return stats.isFile() ? stats.size : 0;
    } catch {
      return 0;
    }
  }

  function readDatabaseFileBytes() {
    return readFileBytes(databasePath)
      + readFileBytes(`${databasePath}-wal`)
      + readFileBytes(`${databasePath}-shm`)
      + readFileBytes(`${databasePath}-journal`);
  }

  /** 递归统计目录下普通文件的字节数；符号链接不跟随，避免环和越界。 */
  function directoryBytes(root, excludedPaths = new Set()) {
    const rootPath = resolve(root);
    const stack = [rootPath];
    let total = 0;
    while (stack.length > 0) {
      const current = stack.pop();
      let entries;
      try {
        entries = readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const fullPath = join(current, entry.name);
        if (excludedPaths.has(fullPath) || entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          stack.push(fullPath);
        } else if (entry.isFile()) {
          try {
            total += statSync(fullPath).size;
          } catch {
            /* 文件可能刚被删除或替换，忽略后继续统计 */
          }
        }
      }
    }
    return total;
  }

  function cancelScheduledVacuum() {
    if (vacuumTimer != null) {
      clearTimeout(vacuumTimer);
      vacuumTimer = null;
    }
  }

  function vacuumDatabase() {
    database.exec('VACUUM');
    database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  function scheduleVacuum({ debounce = false, delayMs = VACUUM_IDLE_DELAY_MS } = {}) {
    if (rawLogMigrationStopped) return;
    if (vacuumTimer != null) {
      if (!debounce) return;
      clearTimeout(vacuumTimer);
      vacuumTimer = null;
    }
    vacuumTimer = setTimeout(() => {
      vacuumTimer = null;
      if (rawLogMigrationStopped) return;
      try {
        vacuumDatabase();
      } catch (error) {
        console.warn(
          `[persistence-service] database vacuum failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }, delayMs);
  }

  function reclaimDatabaseSpace() {
    cancelScheduledVacuum();
    const before = readStorageUsage();
    vacuumDatabase();
    const after = readStorageUsage();
    return {
      freedBytes: Math.max(0, before.databaseBytes - after.databaseBytes),
      usage: after,
    };
  }

  function hasFreeDatabasePages() {
    try {
      return (Number(database.prepare('PRAGMA freelist_count').get()?.freelist_count) || 0) > 0;
    } catch {
      return false;
    }
  }

  function readStorageUsage() {
    const pageSize = Number(database.prepare('PRAGMA page_size').get()?.page_size) || 0;
    const pageCount = Number(database.prepare('PRAGMA page_count').get()?.page_count) || 0;
    const freePageCount = Number(database.prepare('PRAGMA freelist_count').get()?.freelist_count) || 0;
    const totalBytes = Math.max(0, pageCount - freePageCount) * pageSize;
    const storedRawLogCount = Number(countStoredRawLogs.get()?.n) || 0;
    const legacyRawLogCount = Number(countLegacyRawLogs.get()?.n) || 0;
    let storedRawLogBytes = 0;
    try {
      const row = database.prepare("SELECT COALESCE(SUM(pgsize), 0) AS bytes FROM dbstat WHERE name = 'message_raw_logs'").get();
      storedRawLogBytes = Number(row?.bytes) || 0;
    } catch {
      // 极少数 SQLite 构建未启用 dbstat；退回压缩后的日志正文大小。
      storedRawLogBytes = Number(sumStoredRawLogBlobBytes.get()?.bytes) || 0;
    }
    const legacyRawLogBytes = Number(sumLegacyRawLogBytes.get()?.bytes) || 0;
    const rawLogBytes = storedRawLogCount + legacyRawLogCount > 0
      ? Math.min(totalBytes, (storedRawLogCount > 0 ? storedRawLogBytes : 0) + legacyRawLogBytes)
      : 0;
    const databaseBytes = readDatabaseFileBytes();
    const databaseFiles = new Set([
      databasePath,
      `${databasePath}-wal`,
      `${databasePath}-shm`,
      `${databasePath}-journal`,
    ]);
    const appFilesBytes = directoryBytes(appDataRoot, databaseFiles);
    const workspaceBytes = isPathInside(appDataRoot, workspaceRoot) ? 0 : directoryBytes(workspaceRoot);
    const filesBytes = appFilesBytes + workspaceBytes;
    return {
      totalBytes,
      rawLogBytes,
      otherBytes: Math.max(0, totalBytes - rawLogBytes),
      rawLogCount: storedRawLogCount + legacyRawLogCount,
      databaseBytes,
      filesBytes,
      measuredBytes: databaseBytes + filesBytes,
    };
  }

  function clearRawLogsAndReclaimSpace() {
    const before = readStorageUsage();
    if (before.rawLogCount === 0) {
      return { clearedLogs: 0, freedBytes: 0, usage: before };
    }
    database.exec('BEGIN IMMEDIATE');
    try {
      clearStoredRawLogs.run();
      clearLegacyRawLogFields.run();
      // 清掉旧版内联日志后停止迁移，否则后台迁移会把刚删除的日志重新写回压缩表。
      saveRawLogMigrationState({ done: true, lastKey: '' });
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
    cancelScheduledVacuum();
    // VACUUM 才会把已释放的页面归还给文件系统；WAL 截断确保磁盘上的主库同步缩小。
    vacuumDatabase();
    const after = readStorageUsage();
    return {
      clearedLogs: before.rawLogCount,
      freedBytes: Math.max(0, before.totalBytes - after.totalBytes),
      usage: after,
    };
  }

  function normalizeSkillRecord(record) {
    if (!record.unavailableReason && (record.enabled === false || record.activationMode === 'disabled')) {
      return { ...record, enabled: true, activationMode: 'manual' };
    }
    return record;
  }

  async function skillRecordWithMetrics(record) {
    const normalized = normalizeSkillRecord(record);
    if (Number.isSafeInteger(normalized.instructionChars) && Number.isSafeInteger(normalized.estimatedTokens)) return normalized;
    try {
      const parsed = parseSkillMarkdown(await readInstalledSkillMarkdown(dataDir, normalized));
      const instructionChars = parsed.instructions.length;
      return { ...normalized, instructionChars, estimatedTokens: Math.max(1, Math.round(instructionChars / 3.8)) };
    } catch {
      return normalized;
    }
  }

  function findSkillByQualifiedName(qualifiedName) {
    const row = listRecordsByJsonField.get('skills', '$.qualifiedName', qualifiedName);
    return row ? { key: row.record_key, value: JSON.parse(row.value_json) } : null;
  }

  function listSkillRecords() {
    return listRecords.all('skills').map((row) => ({ key: row.record_key, value: JSON.parse(row.value_json) }));
  }

  function replaceSkillBindings(skillKey, bindings) {
    for (const row of listRecordsByJsonField.all('skillTools', '$.skillId', Number(skillKey))) deleteRecord.run('skillTools', row.record_key);
    for (const binding of bindings) {
      const id = allocateNumericRecordId('skillTools');
      saveRecord('skillTools', String(id), { id, skillId: Number(skillKey), ...binding });
    }
  }

  function deleteSkillRecords(skillKey) {
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const row of listRecordsByJsonField.all('skillTools', '$.skillId', Number(skillKey))) deleteRecord.run('skillTools', row.record_key);
      deleteRecord.run('skills', skillKey);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
  const nextNumericRecordKey = database.prepare(`
  SELECT COALESCE(MAX(CAST(record_key AS INTEGER)), 0) + 1 AS next_key
  FROM app_records
  WHERE collection = ? AND record_key GLOB '[0-9]*'
`);
  const getRecordSequence = database.prepare('SELECT next_id FROM record_sequences WHERE collection = ?');
  const saveRecordSequence = database.prepare(`
  INSERT INTO record_sequences (collection, next_id) VALUES (?, ?)
  ON CONFLICT(collection) DO UPDATE SET next_id = excluded.next_id
`);

  function allocateNumericRecordId(collection) {
    database.exec('BEGIN IMMEDIATE');
    try {
      const sequence = getRecordSequence.get(collection);
      const initialId = Number(nextNumericRecordKey.get(collection).next_key);
      const id = Math.max(Number(sequence?.next_id) || 0, initialId);
      saveRecordSequence.run(collection, id + 1);
      database.exec('COMMIT');
      return id;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  function standardSkillBindings(skill) {
    return [
      ...skill.requiredTools.map((toolName) => ({ toolName, source: 'required' })),
      ...(skill.contributedToolDefinitions ?? []).map((definition) => ({ ...definition, source: 'contributed' })),
    ];
  }

  function normalizedBindings(bindings) {
    return JSON.stringify(bindings.map(({ id: _id, skillId: _skillId, ...binding }) => binding));
  }

  async function syncStandardSkills() {
    const scanned = scanStandardSkills();
    const active = new Set(scanned.map((skill) => skill.qualifiedName));
    const existingRows = listSkillRecords();
    const existingByName = new Map(existingRows.map((row) => [row.value.qualifiedName, row]));
    for (const skill of scanned) {
      const existing = existingByName.get(skill.qualifiedName);
      const now = Date.now();
      const id = existing?.value.id ?? allocateNumericRecordId('skills');
      const record = {
        ...(existing?.value ?? {}),
        id,
        qualifiedName: skill.qualifiedName,
        name: skill.metadata.name,
        displayName: skill.metadata.displayName || skill.metadata.name,
        description: skill.metadata.description,
        version: skill.metadata.version,
        sourceType: 'standard',
        installPath: skill.token,
        manifestJson: JSON.stringify(skill.manifest),
        permissionsJson: JSON.stringify(skill.permissions),
        integrityHash: skill.integrityHash,
        instructionChars: skill.instructionChars,
        estimatedTokens: skill.estimatedTokens,
        activationMode: existing?.value.activationMode ?? 'manual',
        trustState: 'user-approved',
        unavailableReason: null,
        enabled: true,
        installedAt: existing?.value.installedAt ?? now,
        updatedAt: existing && existing.value.integrityHash === skill.integrityHash ? existing.value.updatedAt ?? now : now,
      };
      if (!existing || JSON.stringify(record) !== JSON.stringify(existing.value)) {
        saveRecord('skills', String(id), record);
      }
      const bindings = standardSkillBindings(skill);
      if (existing) {
        const current = listRecordsByJsonField.all('skillTools', '$.skillId', Number(existing.key)).map((row) => JSON.parse(row.value_json));
        if (normalizedBindings(current) !== normalizedBindings(bindings)) replaceSkillBindings(existing.key, bindings);
      } else if (bindings.length) {
        replaceSkillBindings(String(id), bindings);
      }
    }
    for (const row of existingRows) {
      if (row.value.sourceType === 'git') {
        await removeInstalledSkill(dataDir, row.value);
        deleteSkillRecords(row.key);
        continue;
      }
      if (row.value.sourceType === 'standard' && !active.has(row.value.qualifiedName)) {
        deleteSkillRecords(row.key);
      }
    }
  }

  const COMFY_CLOUD_BASE_URL = env.NODE_ENV === 'test' && env.COMFY_CLOUD_BASE_URL
    ? env.COMFY_CLOUD_BASE_URL
    : 'https://cloud.comfy.org';

  function comfyHeaders(apiKey, includeContentType = false) {
    return {
      ...(apiKey ? { 'X-API-Key': apiKey } : {}),
      ...(includeContentType ? { 'Content-Type': 'application/json' } : {}),
    };
  }

  function comfyUrl(baseUrl, pathname, search = undefined) {
    let url;
    try {
      url = new URL(pathname, `${baseUrl.replace(/\/+$/, '')}/`);
    } catch {
      throw new Error('Invalid Comfy UI URL');
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Comfy UI URL must use HTTP or HTTPS');
    if (search) url.search = new URLSearchParams(search).toString();
    return url;
  }

  function renderComfyWorkflow(workflowJson, prompt, width, height) {
    const seed = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
    let workflow;
    try {
      workflow = JSON.parse(workflowJson);
    } catch {
      throw new Error('Comfy UI workflow is not valid JSON');
    }
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
      throw new Error('Comfy UI workflow must be an API Format workflow object');
    }
    let promptNodeFound = false;
    const rendered = Object.fromEntries(Object.entries(workflow).map(([nodeId, node]) => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return [nodeId, node];
      const inputs = { ...(node.inputs ?? {}) };
      const title = typeof node._meta?.title === 'string' ? node._meta.title.toLowerCase() : '';
      const classType = typeof node.class_type === 'string' ? node.class_type : '';
      if (classType === 'CLIPTextEncode' && typeof inputs.text === 'string') {
        if (inputs.text.includes('{{prompt}}')) {
          inputs.text = inputs.text.replaceAll('{{prompt}}', prompt);
          promptNodeFound = true;
        } else if (!title.includes('negative')) {
          inputs.text = prompt;
          promptNodeFound = true;
        }
      }
      if (/^Empty.*LatentImage$/.test(classType)
        && Object.hasOwn(inputs, 'width')
        && Object.hasOwn(inputs, 'height')) {
        inputs.width = width;
        inputs.height = height;
      }
      if (classType === 'KSampler') inputs.seed = seed;
      const replace = (value) => {
        if (typeof value !== 'string') return value;
        const exact = value.match(/^\{\{(width|height|seed)\}\}$/);
        if (exact) return { width, height, seed }[exact[1]];
        return value.replaceAll('{{prompt}}', prompt)
          .replaceAll('{{width}}', String(width))
          .replaceAll('{{height}}', String(height))
          .replaceAll('{{seed}}', String(seed));
      };
      return [nodeId, { ...node, inputs: JSON.parse(JSON.stringify(inputs, (_, value) => replace(value))) }];
    }));
    if (!promptNodeFound) throw new Error('Comfy UI workflow must contain a positive CLIPTextEncode prompt node');
    return rendered;
  }

  async function generateComfyImage(baseUrl, workflowJson, prompt, size, apiKey = '') {
    const [width, height] = size.split('*').map(Number);
    const queued = await fetch(comfyUrl(baseUrl, '/prompt'), {
      method: 'POST',
      headers: comfyHeaders(apiKey, true),
      body: JSON.stringify({ prompt: renderComfyWorkflow(workflowJson, prompt, width, height) }),
      signal: AbortSignal.timeout(30_000),
    });
    const queuedPayload = await queued.json().catch(() => null);
    if (!queued.ok || typeof queuedPayload?.prompt_id !== 'string') {
      const detail = queuedPayload?.error?.message ?? queuedPayload?.error ?? queuedPayload?.node_errors;
      throw new Error(detail ? `Comfy UI rejected the workflow: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : `Comfy UI returned HTTP ${queued.status}`);
    }

    const deadline = Date.now() + 180_000;
    let output;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const historyResponse = await fetch(comfyUrl(baseUrl, `/history/${encodeURIComponent(queuedPayload.prompt_id)}`), {
        headers: comfyHeaders(apiKey),
        signal: AbortSignal.timeout(10_000),
      });
      if (!historyResponse.ok) throw new Error(`Unable to read Comfy UI history (HTTP ${historyResponse.status})`);
      const history = await historyResponse.json();
      const entry = history?.[queuedPayload.prompt_id];
      if (entry?.status?.status_str === 'error') throw new Error('Comfy UI failed to execute the workflow');
      output = Object.values(entry?.outputs ?? {}).flatMap((node) => node?.images ?? [])[0];
      if (output?.filename) break;
    }
    if (!output?.filename) throw new Error('Timed out waiting for Comfy UI');

    const imageResponse = await fetch(comfyUrl(baseUrl, '/view', {
      filename: output.filename,
      subfolder: output.subfolder ?? '',
      type: output.type ?? 'output',
    }), {
      headers: comfyHeaders(apiKey),
      signal: AbortSignal.timeout(120_000),
    });
    if (!imageResponse.ok) throw new Error(`Unable to download generated image from Comfy UI (HTTP ${imageResponse.status})`);
    const image = Buffer.from(await imageResponse.arrayBuffer());
    return {
      dataUrl: `data:${imageResponse.headers.get('content-type')?.split(';')[0] || 'image/png'};base64,${image.toString('base64')}`,
      mimeType: imageResponse.headers.get('content-type')?.split(';')[0] || 'image/png',
      width,
      height,
    };
  }

  const server = createServer(async (req, res) => {
    if (!tokenMatches(req.headers['x-persistence-service-token'])) {
      json(res, 401, { ok: false, message: 'Unauthorized persistence service request' });
      return;
    }

    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname.replace(/\/+$/, '') || '/';
      if (req.method === 'GET' && pathname === '/health') {
        json(res, 200, { ok: true, databasePath, lock: lockState(null) });
        return;
      }
      if (req.method !== 'POST') {
        json(res, 405, { ok: false, message: 'Method not allowed' });
        return;
      }

      const bodyLimit = pathname.startsWith('/records/')
        ? MAX_RECORD_BODY_BYTES
        : pathname === '/skills/inspect'
          ? MAX_SKILL_BODY_BYTES
          : MAX_CONTROL_BODY_BYTES;
      const body = await readJson(req, bodyLimit);
      const clientId = typeof body.clientId === 'string' ? body.clientId : '';

      if (pathname === '/lock/status') {
        json(res, 200, { ok: true, lock: lockState(clientId) });
        return;
      }
      if (pathname === '/lock/acquire' || pathname === '/lock/takeover') {
        const existing = writeLock;
        if (!clientId || clientId.length > 255) {
          json(res, 400, { ok: false, message: 'A valid clientId is required' });
          return;
        }
        if (existing && existing.clientId !== clientId && pathname !== '/lock/takeover') {
          json(res, 423, { ok: false, message: 'Another browser currently holds the write lock', lock: lockState(clientId) });
          return;
        }
        setWriteLock({ clientId, leaseId: randomBytes(24).toString('base64url') });
        json(res, 200, { ok: true, leaseId: writeLock.leaseId, lock: lockState(clientId) });
        return;
      }
      if (pathname === '/skills/inspect') {
        json(res, 200, { ok: true, inspection: await inspectSkillSource(body.source) });
        return;
      }
      if (pathname === '/skills/list') {
        await syncStandardSkills();
        const skills = await Promise.all(listSkillRecords().map((row) => skillRecordWithMetrics(row.value)));
        json(res, 200, { ok: true, skills });
        return;
      }
      if (pathname === '/skills/get') {
        const skill = findSkillByQualifiedName(body.qualifiedName);
        if (!skill) {
          json(res, 404, { ok: false, message: 'Skill not found' });
          return;
        }
        json(res, 200, { ok: true, skill: await skillRecordWithMetrics(skill.value) });
        return;
      }
      if (pathname === '/skills/content') {
        const skill = findSkillByQualifiedName(body.qualifiedName);
        const normalized = skill ? normalizeSkillRecord(skill.value) : null;
        const unavailable = Boolean(normalized?.unavailableReason) || !normalized?.enabled || normalized.activationMode === 'disabled';
        if (!skill || unavailable) {
          json(res, 404, { ok: false, message: 'Available Skill not found' });
          return;
        }
        json(res, 200, { ok: true, skill: normalized, content: await readInstalledSkillMarkdown(dataDir, skill.value) });
        return;
      }
      if (pathname === '/skills/install') {
        requireWriter(clientId);
        await syncStandardSkills();
        const inspection = consumeInspection(body.inspectionId, body.integrityHash);
        if (findSkillByQualifiedName(inspection.qualifiedName)) {
          json(res, 409, { ok: false, message: 'A Skill with this qualifiedName is already installed' });
          return;
        }
        const prepared = await prepareSkillInstall(dataDir, inspection);
        const skillId = allocateNumericRecordId('skills');
        const bindingIds = prepared.toolBindings.map(() => allocateNumericRecordId('skillTools'));
        try {
          database.exec('BEGIN IMMEDIATE');
          const record = { ...prepared.record, id: skillId };
          saveRecord('skills', String(skillId), record);
          for (const [index, binding] of prepared.toolBindings.entries()) {
            const id = bindingIds[index];
            saveRecord('skillTools', String(id), { id, skillId, ...binding });
          }
          database.exec('COMMIT');
          json(res, 200, { ok: true, skill: record });
        } catch (error) {
          try { database.exec('ROLLBACK'); } catch { /* transaction may not have started */ }
          await rollbackPreparedInstall(prepared.finalPath);
          throw error;
        }
        return;
      }
      if (pathname === '/skills/install-cli') {
        if (!capabilities.skillsCli) {
          json(res, 501, { ok: false, code: 'skills_cli_unavailable', message: 'The skills CLI is not available in this runtime' });
          return;
        }
        requireWriter(clientId);
        const result = await installSkillWithCli({ source: body.source, skill: body.skill });
        await syncStandardSkills();
        json(res, 200, { ok: true, command: result.command, installed: result.installed });
        return;
      }
      if (pathname === '/skills/update') {
        requireWriter(clientId);
        const skill = findSkillByQualifiedName(body.qualifiedName);
        if (!skill) {
          json(res, 404, { ok: false, message: 'Skill not found' });
          return;
        }
        const changes = {};
        if (body.activationMode != null) {
          if (!['auto', 'manual'].includes(body.activationMode)) {
            json(res, 400, { ok: false, message: 'Invalid automatic-discovery state' });
            return;
          }
          changes.activationMode = body.activationMode;
        }
        changes.updatedAt = Date.now();
        const updated = { ...skill.value, ...changes };
        saveRecord('skills', skill.key, updated);
        json(res, 200, { ok: true, skill: updated });
        return;
      }
      if (pathname === '/skills/remove') {
        requireWriter(clientId);
        await syncStandardSkills();
        const skill = findSkillByQualifiedName(body.qualifiedName);
        if (!skill) {
          json(res, 404, { ok: false, message: 'Skill not found' });
          return;
        }
        if (skill.value.sourceType === 'standard') {
          if (!capabilities.skillsCli) {
            json(res, 501, { ok: false, code: 'skills_cli_unavailable', message: 'The skills CLI is not available in this runtime' });
            return;
          }
          await removeSkillWithCli({ installPath: skill.value.installPath });
          await syncStandardSkills();
        } else {
          await removeInstalledSkill(dataDir, skill.value);
          deleteSkillRecords(skill.key);
        }
        json(res, 200, { ok: true });
        return;
      }
      if (pathname === '/startup/snapshot') {
        if (!clientId || clientId.length > 255) {
          json(res, 400, { ok: false, message: 'A valid clientId is required' });
          return;
        }
        await syncStandardSkills();
        if (!writeLock) setWriteLock({ clientId, leaseId: randomBytes(24).toString('base64url') });
        const collections = {
          settings: [],
          uiState: [],
          providers: [],
          voiceProviders: [],
          imageProviders: [],
          npcs: [],
          sessions: [],
          worldBooks: [],
          tools: [],
          skills: [],
          skillTools: [],
          achievementUnlocks: [],
        };
        for (const row of listStartupRecords.all()) {
          collections[row.collection].push({
            key: row.record_key,
            value: JSON.parse(row.value_json),
            updatedAt: row.updated_at,
          });
        }
        json(res, 200, { ok: true, lock: lockState(clientId), collections });
        return;
      }
      if (pathname === '/storage/usage') {
        json(res, 200, { ok: true, usage: readStorageUsage() });
        return;
      }
      if (pathname === '/storage/clear-raw-logs') {
        requireWriter(clientId);
        json(res, 200, { ok: true, ...clearRawLogsAndReclaimSpace() });
        return;
      }
      if (pathname === '/storage/vacuum') {
        requireWriter(clientId);
        json(res, 200, { ok: true, ...reclaimDatabaseSpace() });
        return;
      }
      if (pathname === '/image/generate') {
        const providerId = Number(body.providerId);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const model = typeof body.model === 'string' ? body.model.trim() : '';
        const size = typeof body.size === 'string' ? body.size.trim() : '1024*1024';
        if (!Number.isInteger(providerId) || providerId <= 0 || !prompt || prompt.length > 10_000 || !model || !/^\d{2,5}\*\d{2,5}$/.test(size)) {
          json(res, 400, { ok: false, message: 'Invalid image generation request' });
          return;
        }
        const record = getRecord.get('imageProviders', String(providerId));
        if (!record) {
          json(res, 404, { ok: false, message: 'Image provider not found' });
          return;
        }
        const provider = JSON.parse(record.value_json);
        const apiKey = typeof provider.apiKey === 'string' ? provider.apiKey.trim() : '';
        if (!provider.isEnabled) {
          json(res, 400, { ok: false, message: 'Image provider is unavailable' });
          return;
        }
        if (provider.kind === 'comfyui' || provider.kind === 'comfyui-cloud') {
          const baseUrl = provider.kind === 'comfyui-cloud'
            ? COMFY_CLOUD_BASE_URL
            : (typeof provider.baseUrl === 'string' ? provider.baseUrl.trim() : '');
          const workflow = typeof provider.workflow === 'string' ? provider.workflow.trim() : '';
          if (!baseUrl || (provider.kind === 'comfyui-cloud' && !apiKey) || !workflow || model !== 'workflow') {
            json(res, 400, { ok: false, message: 'Comfy UI provider is unavailable or its workflow is not configured' });
            return;
          }
          try {
            json(res, 200, { ok: true, ...await generateComfyImage(baseUrl, workflow, prompt, size, provider.kind === 'comfyui-cloud' ? apiKey : '') });
          } catch (error) {
            json(res, 502, { ok: false, message: error instanceof Error ? error.message : 'Comfy UI image generation failed' });
          }
          return;
        }
        if (provider.kind !== 'bailian-token-plan' || !apiKey) {
          json(res, 400, { ok: false, message: 'Image provider is unavailable' });
          return;
        }
        const upstream = await fetch('https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            input: { messages: [{ role: 'user', content: [{ text: prompt }] }] },
            parameters: { size },
          }),
          signal: AbortSignal.timeout(180_000),
        });
        const payload = await upstream.json().catch(() => null);
        if (!upstream.ok) {
          const upstreamMessage = payload?.message ?? payload?.error?.message ?? payload?.code;
          json(res, upstream.status, { ok: false, message: upstreamMessage ? `Image service error: ${upstreamMessage}` : `Image service returned HTTP ${upstream.status}` });
          return;
        }
        const imageUrl = payload?.output?.choices?.[0]?.message?.content?.[0]?.image;
        if (typeof imageUrl !== 'string' || !/^https?:\/\//i.test(imageUrl)) {
          json(res, 502, { ok: false, message: 'Image service did not return a valid image URL' });
          return;
        }
        const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(120_000) });
        if (!imageResponse.ok) {
          imageResponse.body?.cancel();
          json(res, 502, { ok: false, message: `Unable to download generated image (HTTP ${imageResponse.status})` });
          return;
        }
        const image = Buffer.from(await imageResponse.arrayBuffer());
        const mimeType = imageResponse.headers.get('content-type')?.split(';')[0] || 'image/png';
        json(res, 200, {
          ok: true,
          dataUrl: `data:${mimeType};base64,${image.toString('base64')}`,
          mimeType,
          width: payload?.usage?.width ?? null,
          height: payload?.usage?.height ?? null,
        });
        return;
      }
      if (pathname === '/voice/synthesize' || pathname === '/voice/preview') {
        const voiceId = typeof body.voiceId === 'string' ? body.voiceId : '';
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        let kind;
        let apiKey;
        if (pathname === '/voice/preview') {
          kind = body.kind;
          apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
        } else {
          const providerId = Number(body.providerId);
          if (!Number.isInteger(providerId) || providerId <= 0) {
            json(res, 400, { ok: false, message: 'Invalid voice synthesis request' });
            return;
          }
          const record = getRecord.get('voiceProviders', String(providerId));
          if (!record) {
            json(res, 404, { ok: false, message: 'Voice provider not found' });
            return;
          }
          const provider = JSON.parse(record.value_json);
          if (!provider.isEnabled) {
            json(res, 400, { ok: false, message: 'Voice provider or voice is unavailable' });
            return;
          }
          kind = provider.kind;
          apiKey = typeof provider.apiKey === 'string' ? provider.apiKey.trim() : '';
        }
        const allowedVoices = kind === 'deepseek'
          ? new Set(['stella', 'tide'])
          : kind === 'bailian'
            ? new Set(['longanlingxin', 'longanlufeng'])
            : null;
        if (!allowedVoices || !apiKey || !allowedVoices.has(voiceId) || !text || text.length > 10_000) {
          json(res, 400, { ok: false, message: 'Voice provider or voice is unavailable' });
          return;
        }
        const endpoint = kind === 'deepseek'
          ? 'https://api.deepseek.com/v1/tools/tts'
          : 'https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
        const requestBody = kind === 'deepseek'
          ? { text, voice_id: voiceId, format: 'wav', filter_markdown: true }
          : { model: 'qwen-audio-3.0-tts-plus', input: { text, voice: voiceId, format: 'mp3', sample_rate: 22050 } };
        const upstream = await fetch(endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(120_000),
        });
        if (!upstream.ok) {
          const payload = await upstream.json().catch(() => null);
          upstream.body?.cancel();
          const upstreamMessage = payload?.message ?? payload?.error?.message ?? payload?.code;
          json(res, upstream.status, { ok: false, message: upstreamMessage ? `Voice service error: ${upstreamMessage}` : `Voice service returned HTTP ${upstream.status}` });
          return;
        }
        let audioResponse = upstream;
        if (kind === 'bailian') {
          const payload = await upstream.json();
          const rawAudioUrl = payload?.output?.audio?.url;
          const audioUrl = normalizeBailianAudioUrl(rawAudioUrl);
          if (!audioUrl) {
            const upstreamMessage = payload?.message ?? payload?.error?.message ?? payload?.code;
            json(res, 502, { ok: false, message: upstreamMessage ? `Bailian synthesis failed: ${upstreamMessage}` : 'Bailian did not return a valid audio URL' });
            return;
          }
          audioResponse = await fetch(audioUrl, { signal: AbortSignal.timeout(120_000) });
          if (!audioResponse.ok) {
            audioResponse.body?.cancel();
            json(res, 502, { ok: false, message: `Unable to download generated audio (HTTP ${audioResponse.status})` });
            return;
          }
        }
        const audio = Buffer.from(await audioResponse.arrayBuffer());
        res.writeHead(200, {
          'Content-Type': audioResponse.headers.get('content-type') || (kind === 'deepseek' ? 'audio/wav' : 'audio/mpeg'),
          'Content-Length': String(audio.length),
          'Cache-Control': 'no-store',
        });
        res.end(audio);
        return;
      }
      if (!pathname.startsWith('/records/')) {
        json(res, 404, { ok: false, message: `Unknown persistence endpoint: ${pathname}` });
        return;
      }

      const collection = body.collection;
      if (!validCollection(collection)) {
        json(res, 400, { ok: false, message: `Invalid collection for ${pathname}` });
        return;
      }

      if (pathname === '/records/message-raw-log') {
        if (collection !== 'messages' || !validKey(body.key)) {
          json(res, 400, { ok: false, message: 'A valid message key is required' });
          return;
        }
        const stored = getStoredRawLog.get(body.key);
        if (stored) {
          const rawRequestBody = decodeRawLogText(stored.request_body);
          const rawResponseBody = decodeRawLogText(stored.response_body);
          if (rawRequestBody != null || rawResponseBody != null) {
            json(res, 200, { ok: true, rawLog: { rawRequestBody, rawResponseBody } });
            return;
          }
        }
        // 兼容尚未完成后台迁移的旧数据：原文仍在 messages 行内。
        const record = getMessageRawLog.get(body.key);
        const rawRequestBody = record?.raw_request_body ?? null;
        const rawResponseBody = record?.raw_response_body ?? null;
        json(res, 200, {
          ok: true,
          rawLog: rawRequestBody != null || rawResponseBody != null
            ? { rawRequestBody, rawResponseBody }
            : null,
        });
        return;
      }
      if (pathname === '/records/list' || pathname === '/records/list-by-field') {
        let rows;
        if (pathname === '/records/list-by-field') {
          const { field, value } = body;
          if (typeof field !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field)) {
            json(res, 400, { ok: false, message: 'Invalid record field' });
            return;
          }
          if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
            json(res, 400, { ok: false, message: 'Invalid record field value' });
            return;
          }
          rows = listRecordsByJsonField.all(collection, `$.${field}`, value);
        } else {
          rows = listRecords.all(collection);
        }
        const records = rows.map((row) => {
          const value = JSON.parse(row.value_json);
          // 原始请求与响应只在用户显式打开日志时按消息 id 获取，避免长会话重复传输大字段。
          if (collection === 'messages') clientMessageValue(row.record_key, value);
          return { key: row.record_key, value, updatedAt: row.updated_at };
        });
        json(res, 200, { ok: true, records });
        return;
      }
      if (pathname === '/records/get') {
        if (!validKey(body.key)) {
          json(res, 400, { ok: false, message: 'Invalid record key' });
          return;
        }
        const record = getRecord.get(collection, body.key);
        const value = record ? JSON.parse(record.value_json) : null;
        if (collection === 'messages' && value) clientMessageValue(body.key, value);
        json(res, 200, {
          ok: true,
          record: record ? { key: body.key, value, updatedAt: record.updated_at } : null,
        });
        return;
      }
      if (pathname === '/records/allocate-id') {
        requireWriter(clientId);
        json(res, 200, { ok: true, id: allocateNumericRecordId(collection) });
        return;
      }
      if (pathname === '/records/bulk-update') {
        if (!validBulkUpdates(body.updates)) {
          json(res, 400, { ok: false, message: 'Invalid record updates' });
          return;
        }
        requireWriter(clientId);
        bulkUpdateRecords(collection, body.updates);
        json(res, 200, { ok: true });
        return;
      }
      if (pathname === '/records/put') {
        if (!validKey(body.key)) {
          json(res, 400, { ok: false, message: 'Invalid record key' });
          return;
        }
        requireWriter(clientId);
        saveRecord(collection, body.key, body.value);
        json(res, 200, { ok: true });
        return;
      }
      if (pathname === '/records/delete') {
        if (!validKey(body.key)) {
          json(res, 400, { ok: false, message: 'Invalid record key' });
          return;
        }
        requireWriter(clientId);
        deleteRecord.run(collection, body.key);
        if (collection === 'messages') deleteStoredRawLog.run(body.key);
        if (readRawLogMigrationState().done) scheduleVacuum({ debounce: true });
        json(res, 200, { ok: true });
        return;
      }
      if (pathname === '/records/clear') {
        requireWriter(clientId);
        clearCollection.run(collection);
        if (collection === 'messages') clearStoredRawLogs.run();
        if (readRawLogMigrationState().done) scheduleVacuum({ debounce: true });
        json(res, 200, { ok: true });
        return;
      }

      json(res, 404, { ok: false, message: 'Unknown persistence endpoint' });
    } catch (error) {
      const status = typeof error?.status === 'number' ? error.status : 500;
      json(res, status, { ok: false, message: error instanceof Error ? error.message : 'Unexpected persistence service error' });
    }
  });

    await new Promise((resolveListen, rejectListen) => {
      const onError = (error) => {
        server.off('listening', onListening);
        rejectListen(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolveListen();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(PORT, '127.0.0.1');
    }).catch((error) => {
      try { database.close(); } catch { /* ignore */ }
      throw error;
    });
    const address = server.address();
    const actualPort = address && typeof address === 'object' ? address.port : PORT;
    console.log(`[persistence-service] listening on 127.0.0.1:${actualPort}; data: ${databasePath}`);
    if (!readRawLogMigrationState().done) {
      scheduleRawLogMigration();
    } else if (hasFreeDatabasePages()) {
      // 迁移标记已存在但主库仍有空闲页（例如旧版本迁移后没 VACUUM），启动空闲后自动回收。
      scheduleVacuum();
    }

    let closePromise = null;
    function shutdown() {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        rawLogMigrationStopped = true;
        cancelScheduledVacuum();
        if (rawLogMigrationTimer != null) {
          clearTimeout(rawLogMigrationTimer);
          rawLogMigrationTimer = null;
        }
        // 写锁只用于协调当前服务进程连接的浏览器；服务退出后原 clientId 不会再心跳，
        // 必须清除，否则下次启动（尤其随机端口桌面端）会永久落入只读模式。
        try {
          setWriteLock(null);
          database.close();
        } catch {
          /* 打不开/已关闭都仍然继续退出 */
        }
        await new Promise((resolveClose) => {
          server.close(() => resolveClose());
          server.closeAllConnections?.();
        });
      })();
      return closePromise;
    }
    return { server, port: actualPort, databasePath, serviceToken: SERVICE_TOKEN, close: shutdown };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const started = await startPersistenceServer({
      port: process.argv[2] ? Number(process.argv[2]) : undefined,
      env: process.env,
    });
    let shuttingDown = false;
    const onSignal = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      void Promise.race([
        started.close(),
        new Promise((resolveTimeout) => setTimeout(resolveTimeout, 2000).unref()),
      ]).finally(() => process.exit(0));
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
