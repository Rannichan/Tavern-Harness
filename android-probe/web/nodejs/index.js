'use strict';

/**
 * Android 运行时探针：验证 @capawesome/capacitor-nodejs 的嵌入式 Node 24.5.0
 * 是否满足 Tavern Harness 的最低需求。
 *
 * 该目录由 Capacitor 复制到应用的 filesDir（每次更新 APK 时覆盖），因此
 * 所有需要跨重启保存的数据必须写到 bridge.app.datadir() 下。
 *
 * 结果有两份：console（logcat）摘要，以及
 * <datadir>/android-spike/report.json（adb run-as 读取）。
 */

const bridge = require('bridge');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const HOST = '127.0.0.1';
const PORT = 8765;
const ENTRY_EPOCH = Date.now();
const ENTRY_NOW = performance.now();

const dataDir = bridge.app.datadir();
const spikeDir = path.join(dataDir, 'android-spike');
fs.mkdirSync(spikeDir, { recursive: true });

function attempt(work) {
  try {
    return { ok: true, value: work() };
  } catch (error) {
    return {
      ok: false,
      error: `${error && error.name}: ${error && error.message}`,
      code: error && error.code,
      stack: error && error.stack ? String(error.stack).split('\n').slice(0, 8).join('\n') : undefined,
    };
  }
}

function readLaunchCounter() {
  const counterFile = path.join(spikeDir, 'launch-count.txt');
  let previous = 0;
  try {
    previous = Number(fs.readFileSync(counterFile, 'utf8')) || 0;
  } catch {}
  const next = previous + 1;
  fs.writeFileSync(counterFile, String(next));
  return { counterFile, previous, current: next };
}

const report = {
  probe: 'tavern-harness-android-runtime',
  createdAt: new Date().toISOString(),
  runtime: {
    node: process.version,
    versions: process.versions,
    platform: process.platform,
    arch: process.arch,
    execPath: process.execPath,
    cwd: process.cwd(),
    argv: process.argv,
    pid: process.pid,
  },
  dataDir: {
    path: dataDir,
    spikeDir,
    exists: fs.existsSync(dataDir),
    writable: true,
  },
  env: {
    TAVERN_PROBE_ENV: process.env.TAVERN_PROBE_ENV ?? null,
    TMPDIR: process.env.TMPDIR ?? null,
    HOME: process.env.HOME ?? null,
    PWD: process.env.PWD ?? null,
    PATH: process.env.PATH ?? null,
  },
  timing: {
    entryEpoch: ENTRY_EPOCH,
    entryPerformanceNow: ENTRY_NOW,
    processUptimeAtEntryMs: Math.round(process.uptime() * 1000),
  },
  persistence: {},
  fs: attempt(() => {
    const file = path.join(spikeDir, 'fs-probe.txt');
    const token = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(file, token, 'utf8');
    const readBack = fs.readFileSync(file, 'utf8');
    const stat = fs.statSync(file);
    const listing = fs.readdirSync(spikeDir).sort();
    return { file, readBackMatches: readBack === token, size: stat.size, listing };
  }),
  sqlite: attempt(() => {
    const sqliteModule = require('node:sqlite');
    const { DatabaseSync } = sqliteModule;
    if (typeof DatabaseSync !== 'function')
      throw new Error('node:sqlite loaded but DatabaseSync is not a function');
    const dbFile = path.join(spikeDir, 'probe.sqlite');
    const existed = fs.existsSync(dbFile);
    const db = new DatabaseSync(dbFile);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(
      'CREATE TABLE IF NOT EXISTS launches (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, nonce TEXT NOT NULL)',
    );
    const before = Number(db.prepare('SELECT COUNT(*) AS count FROM launches').get().count);
    db.prepare('INSERT INTO launches (at, nonce) VALUES (?, ?)').run(
      new Date().toISOString(),
      crypto.randomUUID(),
    );
    const after = Number(db.prepare('SELECT COUNT(*) AS count FROM launches').get().count);
    const last = db.prepare('SELECT id, at, nonce FROM launches ORDER BY id DESC LIMIT 1').get();
    const arithmetic = db.prepare('SELECT 1 + 1 AS sum').get();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => row.name);
    db.close();
    return {
      available: true,
      exports: Object.keys(sqliteModule),
      databaseSyncType: typeof DatabaseSync,
      dbFile,
      existedBeforeThisLaunch: existed,
      launchesBefore: before,
      launchesAfter: after,
      last,
      arithmetic,
      tables,
    };
  }),
  childProcess: attempt(() => {
    const cp = require('node:child_process');
    const exports = Object.keys(cp);
    let execSync;
    try {
      execSync = { ok: true, stdout: String(cp.execSync('echo probe', { timeout: 2000 })).trim() };
    } catch (error) {
      execSync = { ok: false, error: `${error && error.name}: ${error && error.message}` };
    }
    return {
      moduleLoaded: true,
      exports,
      execSyncType: typeof cp.execSync,
      spawnType: typeof cp.spawn,
      execSync,
    };
  }),
  http: { host: HOST, port: PORT, listening: false },
};

report.childProcessMore = attempt(() => {
  const cp = require('node:child_process');
  const run = (command) => {
    try {
      return { ok: true, stdout: String(cp.execSync(command, { timeout: 5000, encoding: 'utf8' })).slice(0, 1000) };
    } catch (error) {
      return { ok: false, error: `${error && error.name}: ${error && error.message}`.slice(0, 1000) };
    }
  };
  const spawn = cp.spawnSync('/system/bin/sh', ['-c', 'echo spawn-ok'], { timeout: 5000, encoding: 'utf8' });
  return {
    id: run('id'),
    uname: run('uname -a'),
    binaries: run('command -v sh; command -v node; command -v npx; command -v ls'),
    npxVersion: run('npx --version'),
    shStat: run('ls -l /system/bin/sh'),
    spawnSync: {
      status: spawn.status,
      stdout: spawn.stdout,
      stderr: String(spawn.stderr || '').slice(0, 500),
      error: spawn.error ? String(spawn.error) : null,
    },
  };
});

report.persistence = readLaunchCounter();

function logSummary(stage) {
  const sqlite = report.sqlite.ok
    ? {
        available: true,
        launchesBefore: report.sqlite.value.launchesBefore,
        launchesAfter: report.sqlite.value.launchesAfter,
      }
    : { available: false, error: report.sqlite.error };
  console.log(
    '[android-probe] ' +
      JSON.stringify({
        stage,
        node: report.runtime.node,
        platform: report.runtime.platform,
        arch: report.runtime.arch,
        sqlite,
        fsOk: report.fs.ok,
        childProcessOk: report.childProcess.ok,
        childProcessError: report.childProcess.ok ? undefined : report.childProcess.error,
        childProcessExec: report.childProcess.ok ? report.childProcess.value.execSync : undefined,
        fileLaunchCount: report.persistence.current,
        env: report.env.TAVERN_PROBE_ENV,
        dataDir: report.dataDir.path,
        timing: report.timing,
      }),
  );
}

function writeReport() {
  fs.writeFileSync(path.join(spikeDir, 'report.json'), JSON.stringify(report, null, 2));
}

function publicReport() {
  return {
    runtime: report.runtime,
    dataDir: report.dataDir,
    env: report.env,
    timing: report.timing,
    persistence: report.persistence,
    fs: report.fs,
    sqlite: report.sqlite,
    childProcess: report.childProcess,
    http: report.http,
  };
}

function boundaryView(headers, method) {
  // 镜像 server/local-service/api-boundary.mjs 的判断，用于确认同源页面的请求
  // 在现有边界下会被放行。真正的实现在进程内适配时直接复用原模块。
  const origin = headers.origin;
  const host = headers.host;
  if ((method || 'GET').toUpperCase() === 'GET')
    return { pass: headers['sec-fetch-site'] !== 'cross-site', origin, host };
  if (headers['sec-fetch-site'] === 'cross-site')
    return { pass: false, reason: 'cross-site', origin, host };
  if (!origin)
    return { pass: false, reason: 'missing-origin', origin, host };
  try {
    return {
      pass: new URL(origin).host.toLowerCase() === String(host).toLowerCase(),
      origin,
      host,
      secFetchSite: headers['sec-fetch-site'],
      secFetchMode: headers['sec-fetch-mode'],
    };
  } catch {
    return { pass: false, reason: 'invalid-origin', origin, host };
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const sendJson = (status, payload) => {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  };

  if (url.pathname === '/health') {
    sendJson(200, { ok: true, uptimeMs: Math.round(process.uptime() * 1000) });
    return;
  }

  if (url.pathname === '/probe') {
    sendJson(200, {
      ...publicReport(),
      request: {
        host: req.headers.host,
        origin: req.headers.origin ?? null,
        secFetchSite: req.headers['sec-fetch-site'] ?? null,
      },
    });
    return;
  }

  if (url.pathname === '/probe/echo' && req.method === 'POST') {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      sendJson(200, {
        ok: true,
        method: req.method,
        receivedBody: body,
        headers: {
          host: req.headers.host,
          origin: req.headers.origin ?? null,
          secFetchSite: req.headers['sec-fetch-site'] ?? null,
          secFetchMode: req.headers['sec-fetch-mode'] ?? null,
          contentType: req.headers['content-type'] ?? null,
        },
        boundary: boundaryView(req.headers, req.method),
      });
    });
    return;
  }

  if (url.pathname === '/probe/webview' && req.method === 'POST') {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (error) {
        sendJson(400, { ok: false, error: String(error) });
        return;
      }
      report.webviewHttpReport = payload;
      report.receivedAt = new Date().toISOString();
      writeReport();
      sendJson(200, { ok: true });
    });
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    try {
      const html = fs.readFileSync(path.join(__dirname, 'served.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    } catch (error) {
      sendJson(500, { ok: false, error: String(error) });
    }
    return;
  }

  sendJson(404, { ok: false, error: 'not found' });
});

server.on('error', (error) => {
  report.http.error = `${error.name}: ${error.message}`;
  writeReport();
  logSummary('server-error');
});

server.listen(PORT, HOST, () => {
  report.http.listening = true;
  report.timing.listeningEpoch = Date.now();
  report.timing.msFromEntryToListen = Math.round(performance.now() - ENTRY_NOW);
  report.timing.processUptimeAtListenMs = Math.round(process.uptime() * 1000);
  writeReport();
  logSummary('listening');
  // 同时通知 WebView（bridge）与写入磁盘（run-as 读取）。
  try {
    bridge.channel.post('probe:node-started', publicReport());
  } catch (error) {
    console.log('[android-probe] channel.post failed: ' + error);
  }
});

bridge.channel.on('probe:ping', () => {
  try {
    bridge.channel.post('probe:node-started', publicReport());
  } catch (error) {
    console.log('[android-probe] channel.post failed: ' + error);
  }
});

bridge.channel.on('probe:webview', (payload) => {
  report.webviewReports = report.webviewReports || [];
  report.webviewReports.push(payload);
  report.receivedAt = new Date().toISOString();
  try {
    writeReport();
  } catch (error) {
    console.log('[android-probe] writeReport failed: ' + error);
  }
  try {
    bridge.channel.post('probe:webview-ack', { ok: true, reports: report.webviewReports.length });
  } catch {}
});

// 让 `fs.existsSync` 等结果在写盘前完整。
report.bootCounter = report.persistence;
writeReport();
logSummary('entry');
