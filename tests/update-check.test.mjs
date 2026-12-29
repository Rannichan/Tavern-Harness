import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { compileFunction } from 'node:vm';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startLocalServer } from '../server/local-server.mjs';
import {
  NPM_INSTALL_COMMAND,
  androidApkAssetName,
  compareVersions,
  desktopArtifactName,
  fetchGithubLatestVersion,
  fetchNpmLatestVersion,
  githubReleaseAssetName,
  isNewerVersion,
  latestVersionFromReleaseUrl,
  normalizeVersion,
  parseChecksums,
  releaseAssetUrl,
  releaseUrl,
} from '../server/local-service/update-info.mjs';
import { createUpdateMiddleware } from '../server/local-service/update-middleware.mjs';
import { buildMacInstallScript, shellQuote } from '../electron/update-install-script.mjs';
import * as updateInfo from '../server/local-service/update-info.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

function desktopUpdaterHarness({ platform = 'win32' } = {}) {
  const state = {
    timers: new Set(), files: new Map(), removed: [], handles: [], readers: [], fetches: [],
    progress: [], spawns: [], commands: [], quit: false,
  };
  const workDir = join(root, "update test's work");
  const app = { isPackaged: true, getVersion: () => '1.0.0', quit: () => { state.quit = true; } };
  state.fetch = async (url) => {
    if (url.endsWith('/SHA256SUMS.txt')) {
      const [filename, data] = [...state.files][0];
      return state.response(`${createHash('sha256').update(data).digest('hex')}  ${filename.slice(workDir.length + 1)}\n`);
    }
    return state.response('installer');
  };
  state.response = (body, options) => {
    const response = new Response(body, options);
    const getReader = response.body.getReader.bind(response.body);
    response.body.getReader = () => {
      const reader = getReader();
      const record = { cancelled: false, released: false };
      state.readers.push(record);
      return {
        read: () => reader.read(),
        cancel: () => { record.cancelled = true; return reader.cancel(); },
        releaseLock: () => { record.released = true; reader.releaseLock(); },
      };
    };
    return response;
  };
  state.timeout = () => {
    const timer = [...state.timers].find((entry) => entry.delay > 20_000);
    assert.ok(timer, 'download deadline must remain active');
    assert.ok(timer.delay <= 15 * 60_000, 'download deadline must be bounded');
    timer.callback();
  };
  const dependencies = {
    ...updateInfo,
    app,
    BrowserWindow: { getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: (_channel, progress) => state.progress.push(progress) },
    }] },
    ipcMain: {},
    net: { fetch: (url, init) => { state.fetches.push({ url, init }); return state.fetch(url, init); } },
    createHash,
    createReadStream: (path, { signal }) => Readable.from([state.files.get(path)], { signal }),
    access: async () => {}, chmod: async () => {}, mkdir: async () => {},
    mkdtemp: async () => workDir,
    open: async (path) => {
      if (state.openError) throw state.openError;
      const handle = {
        closed: false,
        write: async (data) => {
          if (state.writeError) throw state.writeError;
          state.files.set(path, Buffer.concat([state.files.get(path) || Buffer.alloc(0), data]));
        },
        close: async () => { handle.closed = true; },
      };
      state.handles.push(handle);
      state.files.set(path, Buffer.alloc(0));
      return handle;
    },
    readdir: async () => ['Tavern Harness.app'],
    rm: async (path) => { state.removed.push(path); },
    writeFile: async (path, data) => { state.files.set(path, data); },
    fsConstants: { W_OK: 2 }, tmpdir: () => root, dirname, join,
    execFile: async (...args) => { state.commands.push(args); },
    spawn: (...args) => {
      const child = new EventEmitter();
      child.unref = () => { child.unreferenced = true; };
      state.spawns.push({ args, child });
      queueMicrotask(() => child.emit(state.spawnError ? 'error' : 'spawn', state.spawnError));
      return child;
    },
    promisify: (fn) => fn,
    buildMacInstallScript,
    process: { platform, arch: 'x64', pid: 1234, execPath: '/Applications/Tavern Harness.app/Contents/MacOS/Tavern Harness', env: { SystemRoot: 'C:\\Windows' } },
    setTimeout: (callback, delay) => {
      const timer = { callback, delay };
      state.timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => state.timers.delete(timer),
  };
  // Inject Electron and OS resources while executing the actual updater implementation.
  const source = readFileSync(join(root, 'electron/updater.mjs'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace(/^export /gm, '');
  const updater = compileFunction(`${source}\nreturn { installDesktopUpdate };`, Object.keys(dependencies))(...Object.values(dependencies));
  return { ...updater, state, workDir };
}

function mockGithubResponse(version) {
  return {
    ok: true,
    status: 200,
    url: `https://github.com/Rannichan/Tavern-Harness/releases/tag/v${version}`,
    headers: new Headers(),
  };
}

async function withUpdateServer(options, run) {
  const middleware = createUpdateMiddleware(options);
  const server = http.createServer((req, res) => {
    middleware(req, res, () => {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'not_found' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === 'string' ? 0 : address.port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('版本比较只接受 X.Y.Z，并正确判断新旧', () => {
  assert.equal(normalizeVersion('v1.2.3'), '1.2.3');
  assert.equal(normalizeVersion(' 1.2.3 '), '1.2.3');
  assert.equal(normalizeVersion('1.2'), null);
  assert.equal(normalizeVersion('1.2.3-beta.1'), null);
  assert.equal(normalizeVersion(null), null);

  assert.ok(compareVersions('1.2.4', '1.2.3') > 0);
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.equal(compareVersions('1.2.3', 'v1.2.3'), 0);
  assert.equal(isNewerVersion('1.2.3', '1.2.3'), false);
  assert.equal(isNewerVersion('1.2.3', '1.2.4'), true);
  assert.equal(isNewerVersion('1.2.3', 'not-a-version'), false);
});

test('Release 地址与各平台安装包命名和发布配置一致', () => {
  assert.equal(releaseUrl('1.2.3'), 'https://github.com/Rannichan/Tavern-Harness/releases/tag/v1.2.3');
  assert.equal(
    releaseAssetUrl('1.2.3', 'Tavern Harness Setup 1.2.3-x64.exe'),
    'https://github.com/Rannichan/Tavern-Harness/releases/download/v1.2.3/Tavern.Harness.Setup.1.2.3-x64.exe',
  );
  assert.equal(githubReleaseAssetName('Tavern Harness-1.2.3-arm64.dmg'), 'Tavern.Harness-1.2.3-arm64.dmg');
  assert.equal(desktopArtifactName('1.2.3', 'darwin', 'arm64'), 'Tavern Harness-1.2.3-arm64.dmg');
  assert.equal(desktopArtifactName('1.2.3', 'win32', 'x64'), 'Tavern Harness Setup 1.2.3-x64.exe');
  assert.equal(desktopArtifactName('1.2.3', 'linux', 'x64'), null);
  assert.equal(desktopArtifactName('1.2.3', 'darwin', 'ia32'), null);
  assert.equal(androidApkAssetName('1.2.3'), 'Tavern-Harness-1.2.3-android-arm64.apk');
});

test('SHA256SUMS 支持带空格的安装包名', () => {
  const digest = 'a'.repeat(64);
  const checksums = parseChecksums([
    `${digest}  Tavern Harness-1.2.3-arm64.dmg`,
    `${'b'.repeat(64)} *Tavern Harness Setup 1.2.3-x64.exe`,
    'bad line',
  ].join('\n'));
  assert.equal(checksums.get('Tavern Harness-1.2.3-arm64.dmg'), digest);
  assert.equal(checksums.get('Tavern Harness Setup 1.2.3-x64.exe'), 'b'.repeat(64));
  assert.equal(checksums.size, 2);
});

test('macOS 更新 helper 正确转义包含空格和单引号的路径', () => {
  assert.equal(shellQuote("/Applications/Tavern Harness.app"), "'/Applications/Tavern Harness.app'");
  assert.equal(shellQuote("a'b"), "'a'\\''b'");
  const script = buildMacInstallScript({
    pid: 1234,
    stagedApp: "/tmp/Tavern Harness.app",
    destination: "/Applications/Tavern Harness.app",
    workDir: "/tmp/tavern update",
  });
  assert.match(script, /while kill -0 "\$pid" 2>\/dev\/null; do sleep 0\.5; done/);
  assert.match(script, /'\/tmp\/Tavern Harness\.app'/);
  assert.match(script, /'\/Applications\/Tavern Harness\.app'/);
  assert.match(script, /if '\/usr\/bin\/ditto' "\$staged" "\$destination"; then/);
  assert.match(script, /mv "\$backup" "\$destination"/);
});

test('macOS 更新 helper 成功替换 .app 并清理工作目录', {
  skip: process.platform === 'win32' ? 'helper script is POSIX-only' : false,
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'tavern-harness-mac-helper-'));
  try {
    const staged = join(root, 'Staged.app');
    const destination = join(root, 'Tavern Harness.app');
    const workDir = join(root, 'work');
    mkdirSync(staged);
    mkdirSync(destination);
    mkdirSync(workDir);
    writeFileSync(join(staged, 'version.txt'), 'new');
    writeFileSync(join(destination, 'version.txt'), 'old');

    const fakeDitto = join(root, 'fake-ditto');
    writeFileSync(fakeDitto, '#!/bin/sh\nexec /bin/cp -R "$@"\n');
    chmodSync(fakeDitto, 0o700);
    const scriptPath = join(workDir, 'install-update.sh');
    writeFileSync(scriptPath, buildMacInstallScript({
      pid: 2_147_483_647,
      stagedApp: staged,
      destination,
      workDir,
      dittoCommand: fakeDitto,
      openCommand: '/usr/bin/true',
    }), { mode: 0o700 });

    const result = spawnSync('/bin/sh', [scriptPath], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(destination, 'version.txt'), 'utf8'), 'new');
    assert.equal(existsSync(workDir), false, 'helper should clean its working directory');
    assert.deepEqual(
      readdirSync(root).filter((entry) => entry.includes('tavern-harness-backup')),
      [],
      'helper should remove the old bundle after a successful copy',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('macOS 更新 helper 复制失败时恢复旧版本', {
  skip: process.platform === 'win32' ? 'helper script is POSIX-only' : false,
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'tavern-harness-mac-helper-fail-'));
  try {
    const staged = join(root, 'Staged.app');
    const destination = join(root, 'Tavern Harness.app');
    const workDir = join(root, 'work');
    mkdirSync(staged);
    mkdirSync(destination);
    mkdirSync(workDir);
    writeFileSync(join(staged, 'version.txt'), 'new');
    writeFileSync(join(destination, 'version.txt'), 'old');

    const failingDitto = join(root, 'failing-ditto');
    writeFileSync(failingDitto, '#!/bin/sh\nexit 1\n');
    chmodSync(failingDitto, 0o700);
    const scriptPath = join(workDir, 'install-update.sh');
    writeFileSync(scriptPath, buildMacInstallScript({
      pid: 2_147_483_647,
      stagedApp: staged,
      destination,
      workDir,
      dittoCommand: failingDitto,
      openCommand: '/usr/bin/true',
    }), { mode: 0o700 });

    const result = spawnSync('/bin/sh', [scriptPath], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(destination, 'version.txt'), 'utf8'), 'old');
    assert.equal(existsSync(workDir), false, 'helper should clean its working directory after rollback');
    assert.deepEqual(
      readdirSync(root).filter((entry) => entry.includes('tavern-harness-backup')),
      [],
      'helper should move the backup back into place',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('desktop download timeout aborts stalled installer/checksum requests and permits retry', async (t) => {
  for (const phase of ['installer headers', 'installer body', 'checksum headers', 'checksum body']) {
    await t.test(phase, async () => {
      const { installDesktopUpdate, state, workDir } = desktopUpdaterHarness();
      const defaultFetch = state.fetch;
      const signals = [];
      state.fetch = async (url, { signal }) => {
        signals.push(signal);
        const checksum = url.endsWith('/SHA256SUMS.txt');
        if (checksum !== phase.startsWith('checksum')) return defaultFetch(url);
        if (phase.endsWith('headers')) {
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            state.timeout();
          });
        }
        return state.response(new ReadableStream({
          start(controller) {
            signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
            queueMicrotask(() => state.timeout());
          },
        }));
      };
      const result = await installDesktopUpdate('1.2.3');
      assert.equal(result.code, 'download_timeout');
      assert.equal(result.ok, false);
      assert.ok(signals.every((signal) => signal === signals[0] && signal.aborted));
      assert.deepEqual(state.removed, [workDir]);
      assert.ok(state.handles.every((handle) => handle.closed));
      assert.ok(state.readers.every((reader) => reader.released));
      assert.equal(state.timers.size, 0);
      assert.equal(state.spawns.length, 0);
      assert.equal(state.progress.at(-1).code, 'download_timeout');
      state.fetch = async () => { throw new Error('retry reached network'); };
      assert.match((await installDesktopUpdate('1.2.3')).message, /retry reached network/);
    });
  }
});

test('desktop download errors release readers, close files and remove the work directory', async (t) => {
  for (const failure of ['open', 'write', 'read', 'http', 'checksum', 'checksum http', 'spawn']) {
    await t.test(failure, async () => {
      const { installDesktopUpdate, state, workDir } = desktopUpdaterHarness();
      const error = new Error(`${failure} failed`);
      let response;
      let bodyCancelled = false;
      if (failure === 'open') state.openError = error;
      if (failure === 'write') state.writeError = error;
      if (failure === 'spawn') state.spawnError = error;
      if (failure === 'read') {
        state.fetch = async () => state.response(new ReadableStream({ start(controller) { controller.error(error); } }));
      }
      if (failure === 'http' || failure === 'checksum http') {
        const defaultFetch = state.fetch;
        state.fetch = async (url) => {
          if (failure === 'checksum http' && !url.endsWith('/SHA256SUMS.txt')) return defaultFetch(url);
          response = state.response(new ReadableStream({ cancel() { bodyCancelled = true; } }), { status: 503 });
          return response;
        };
      }
      if (failure === 'checksum') {
        const defaultFetch = state.fetch;
        state.fetch = async (url) => url.endsWith('/SHA256SUMS.txt')
          ? new Response(`${'0'.repeat(64)}  Tavern Harness Setup 1.2.3-x64.exe\n`)
          : defaultFetch(url);
      }
      const result = await installDesktopUpdate('1.2.3');
      assert.equal(result.ok, false);
      assert.equal(result.code, failure === 'checksum' ? 'checksum_mismatch'
        : failure === 'http' ? 'download_failed'
          : failure === 'checksum http' ? 'checksum_unavailable' : 'install_failed');
      assert.deepEqual(state.removed, [workDir]);
      assert.ok(state.handles.every((handle) => handle.closed));
      assert.ok(state.readers.every((reader) => reader.released));
      if (failure === 'open' || failure === 'write' || failure === 'read') assert.ok(state.readers[0].cancelled);
      if (response) assert.equal(bodyCancelled, true);
      assert.equal(state.timers.size, 0);
      state.fetch = async () => { throw new Error('retry reached network'); };
      assert.match((await installDesktopUpdate('1.2.3')).message, /retry reached network/);
    });
  }
});

test('Windows hands installer cleanup to a detached helper that waits for the installer tree', async () => {
  const { installDesktopUpdate, state, workDir } = desktopUpdaterHarness();
  assert.deepEqual(await installDesktopUpdate('1.2.3'), { ok: true, restarting: true });
  assert.deepEqual(state.removed, [], 'the application must not delete a running installer');
  assert.ok(state.handles.every((handle) => handle.closed));
  assert.ok(state.readers.every((reader) => reader.released && !reader.cancelled));
  assert.equal(state.fetches.length, 2);
  assert.equal(state.fetches[0].init.signal, state.fetches[1].init.signal);
  assert.equal(state.fetches[0].init.signal.aborted, false);
  const [{ args: [command, args, options], child }] = state.spawns;
  assert.match(command, /WindowsPowerShell.*powershell\.exe$/);
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  const script = Buffer.from(args[3], 'base64').toString('utf16le');
  assert.match(script, /Start-Process .*'--updated', '\/S', '--force-run'.* -Wait\n\} catch \{ exit 1 \}/);
  assert.ok(script.includes(`-FilePath '${join(workDir, 'Tavern Harness Setup 1.2.3-x64.exe').replaceAll("'", "''")}'`));
  assert.ok(script.includes(`Remove-Item -LiteralPath '${workDir.replaceAll("'", "''")}' -Recurse -Force`));
  assert.ok(script.indexOf('Remove-Item') > script.indexOf('-Wait'));
  assert.match(script, /\$attempt -lt 30/);
  assert.equal(options.detached, true);
  assert.equal(options.windowsHide, true);
  assert.equal(options.cwd, dirname(workDir), 'the cleanup helper must not hold the work directory open');
  assert.equal(child.unreferenced, true);
  assert.equal((await installDesktopUpdate('1.2.3')).code, 'update_in_progress');
  assert.equal(state.timers.size, 1, 'only the quit timer survives handoff');
  const [quitTimer] = state.timers;
  assert.equal(quitTimer.delay, 500);
  quitTimer.callback();
  assert.equal(state.quit, true);
});

test('macOS retains staged replacement and helper-owned cleanup after downloads finish', async () => {
  const { installDesktopUpdate, state } = desktopUpdaterHarness({ platform: 'darwin' });
  assert.deepEqual(await installDesktopUpdate('1.2.3'), { ok: true, restarting: true });
  assert.deepEqual(state.removed, []);
  assert.deepEqual(state.commands.map(([command]) => command), ['hdiutil', 'ditto', 'hdiutil']);
  assert.equal(state.spawns[0].args[0], '/bin/sh');
  assert.equal(state.timers.size, 1);
  assert.equal([...state.timers][0].delay, 500);
  const script = [...state.files.values()].find((value) => typeof value === 'string' && value.startsWith('#!/bin/sh'));
  assert.match(script, /while kill -0/);
  assert.match(script, /rm -rf "\$backup" "\$workdir"/);
});

test('最新版本查询：npm 走 dist-tags，GitHub 走 latest 重定向', async () => {
  const calls = [];
  const npmVersion = await fetchNpmLatestVersion({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ latest: '3.4.5' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  assert.equal(npmVersion, '3.4.5');
  assert.equal(calls[0].url, 'https://registry.npmjs.org/-/package/tavern-harness/dist-tags');
  assert.match(calls[0].init.headers['User-Agent'], /^TavernHarness\//);

  const githubVersion = await fetchGithubLatestVersion({
    fetchImpl: async (url) => {
      assert.equal(url, 'https://github.com/Rannichan/Tavern-Harness/releases/latest');
      return mockGithubResponse('4.5.6');
    },
  });
  assert.equal(githubVersion, '4.5.6');
  assert.equal(latestVersionFromReleaseUrl('https://github.com/Rannichan/Tavern-Harness/releases/tag/v7.8.9'), '7.8.9');
  assert.equal(latestVersionFromReleaseUrl('https://example.com/not-a-release'), null);
});

test('检查 API：npm 渠道返回更新命令与发布链接', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ latest: '2.0.0' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
  await withUpdateServer({ version: '1.0.0', platform: 'linux', arch: 'x64', fetchImpl }, async (base) => {
    const response = await fetch(`${base}/api-update/check`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.channel, 'npm');
    assert.equal(body.currentVersion, '1.0.0');
    assert.equal(body.latestVersion, '2.0.0');
    assert.equal(body.hasUpdate, true);
    assert.equal(body.installMethod, 'npm');
    assert.equal(body.installCommand, NPM_INSTALL_COMMAND);
    assert.equal(body.releaseUrl, 'https://github.com/Rannichan/Tavern-Harness/releases/tag/v2.0.0');
    assert.equal(body.downloadUrl, undefined);

    const post = await fetch(`${base}/api-update/check`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET');
  });
});

test('检查 API：Android 渠道返回当前架构可下载的 APK 地址', async () => {
  await withUpdateServer({
    version: '1.5.0',
    platform: 'android',
    arch: 'arm64',
    fetchImpl: async () => mockGithubResponse('1.6.0'),
  }, async (base) => {
    const response = await fetch(`${base}/api-update/check`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.channel, 'github');
    assert.equal(body.hasUpdate, true);
    assert.equal(body.installMethod, 'apk');
    assert.equal(body.installCommand, undefined);
    assert.equal(
      body.downloadUrl,
      'https://github.com/Rannichan/Tavern-Harness/releases/download/v1.6.0/Tavern-Harness-1.6.0-android-arm64.apk',
    );
  });
});

test('检查 API：已是最新版本与上游失败都有明确结果', async () => {
  await withUpdateServer({
    version: '2.0.0',
    platform: 'linux',
    fetchImpl: async () => new Response(JSON.stringify({ latest: '2.0.0' }), { status: 200 }),
  }, async (base) => {
    const body = await (await fetch(`${base}/api-update/check`)).json();
    assert.equal(body.ok, true);
    assert.equal(body.hasUpdate, false);
  });

  await withUpdateServer({
    version: '2.0.0',
    platform: 'linux',
    fetchImpl: async () => { throw new Error('offline'); },
  }, async (base) => {
    const response = await fetch(`${base}/api-update/check`);
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.ok, false);
    assert.equal(body.code, 'update_check_failed');
    assert.match(body.message, /offline/);
  });
});

test('本地服务接线后 /api-update/check 可用，非 API 路径继续 404', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tavern-harness-update-'));
  const previous = {
    data: process.env.TAVERN_HARNESS_DATA_DIR,
    runtime: process.env.TAVERN_HARNESS_RUNTIME_DIR,
    workspace: process.env.TAVERN_HARNESS_WORKSPACE,
  };
  process.env.TAVERN_HARNESS_DATA_DIR = join(dir, 'data');
  process.env.TAVERN_HARNESS_RUNTIME_DIR = dir;
  process.env.TAVERN_HARNESS_WORKSPACE = join(dir, 'workspace');
  let started;
  try {
    started = await startLocalServer({
      root,
      host: '127.0.0.1',
      port: 0,
      version: '1.0.0',
      runtime: 'in-process',
      fetchImpl: async () => new Response(JSON.stringify({ latest: '1.1.0' }), { status: 200 }),
    });
    const response = await fetch(`${started.url}api-update/check`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.latestVersion, '1.1.0');
    assert.equal(body.hasUpdate, true);

    const missing = await fetch(`${started.url}api-update/not-found`);
    assert.equal(missing.status, 404);
  } finally {
    await started?.close();
    for (const [key, value] of Object.entries({
      TAVERN_HARNESS_DATA_DIR: previous.data,
      TAVERN_HARNESS_RUNTIME_DIR: previous.runtime,
      TAVERN_HARNESS_WORKSPACE: previous.workspace,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
