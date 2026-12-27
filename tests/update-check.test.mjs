import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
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
import { join } from 'node:path';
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

const root = fileURLToPath(new URL('..', import.meta.url));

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
