import { app, BrowserWindow, ipcMain, net } from 'electron';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  desktopArtifactName,
  fetchGithubLatestVersion,
  isNewerVersion,
  normalizeVersion,
  parseChecksums,
  releaseAssetUrl,
  releaseUrl,
} from '../server/local-service/update-info.mjs';
import { buildMacInstallScript } from './update-install-script.mjs';

const execFileAsync = promisify(execFile);
const CHECK_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const SHA256SUMS_FILE = 'SHA256SUMS.txt';
let installInProgress = false;

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error) {
  return error && typeof error === 'object' && typeof error.code === 'string' ? error.code : 'install_failed';
}

function failure(code, message) {
  return { ok: false, code, message: message || code };
}

function sendProgress(payload) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('tavern-updater:progress', payload);
    }
  }
}

function userAgent() {
  return `TavernHarness/${app.getVersion()} (desktop)`;
}

export async function checkForDesktopUpdate() {
  if (!app.isPackaged) {
    return failure('unsupported', 'Automatic updates are only available in the installed desktop app');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    // Electron 的 net.fetch() 不填充 Response.url，无法从 `/releases/latest`
    // 的最终地址读取 tag；版本检查沿用 Node fetch，下载仍走 Chromium 网络栈。
    const latestVersion = await fetchGithubLatestVersion({
      fetchImpl: (url, init) => fetch(url, init),
      userAgent: userAgent(),
      signal: controller.signal,
    });
    const currentVersion = app.getVersion();
    const hasUpdate = isNewerVersion(currentVersion, latestVersion);
    const artifact = desktopArtifactName(latestVersion, process.platform, process.arch);
    const result = {
      ok: true,
      currentVersion,
      latestVersion,
      hasUpdate,
      checkedAt: new Date().toISOString(),
      releaseUrl: releaseUrl(latestVersion),
      installMethod: artifact ? 'desktop' : 'manual',
    };
    if (hasUpdate && artifact) result.downloadUrl = releaseAssetUrl(latestVersion, artifact);
    return result;
  } catch (error) {
    return failure(controller.signal.aborted ? 'update_check_timeout' : 'check_failed', errorMessage(error));
  } finally {
    clearTimeout(timer);
  }
}

async function sha256File(path, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

async function downloadToFile(url, destination, onProgress, signal) {
  let response;
  let reader;
  let handle;
  let complete = false;
  try {
    response = await net.fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal,
      headers: {
        Accept: 'application/octet-stream',
        'User-Agent': userAgent(),
      },
    });
    if (!response.ok || !response.body) {
      throw codedError('download_failed', `Update download returned HTTP ${response.status}`);
    }
    const total = Number(response.headers.get('content-length')) || 0;
    reader = response.body.getReader();
    handle = await open(destination, 'w');
    let received = 0;
    let lastReport = 0;
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      await handle.write(value);
      received += value.byteLength;
      const now = Date.now();
      if (now - lastReport >= 150) {
        lastReport = now;
        onProgress(total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : undefined);
      }
    }
    complete = true;
  } finally {
    try {
      if (reader) {
        try {
          if (!complete) await reader.cancel().catch(() => {});
        } finally {
          reader.releaseLock();
        }
      } else {
        await response?.body?.cancel().catch(() => {});
      }
    } finally {
      await handle?.close();
    }
  }
  onProgress(100);
}

async function verifyChecksum(version, filename, filePath, signal) {
  const response = await net.fetch(releaseAssetUrl(version, SHA256SUMS_FILE), {
    signal,
    headers: { 'User-Agent': userAgent() },
  });
  let reader;
  let complete = false;
  let checksums;
  try {
    if (!response.ok || !response.body) {
      throw codedError('checksum_unavailable', `SHA256SUMS.txt returned HTTP ${response.status}`);
    }
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    complete = true;
    checksums = parseChecksums(text + decoder.decode());
  } finally {
    if (reader) {
      try {
        if (!complete) await reader.cancel().catch(() => {});
      } finally {
        reader.releaseLock();
      }
    } else {
      await response.body?.cancel().catch(() => {});
    }
  }
  signal.throwIfAborted();
  const expected = checksums.get(filename);
  if (!expected) {
    throw codedError('checksum_unavailable', `SHA256SUMS.txt has no entry for ${filename}`);
  }
  const actual = await sha256File(filePath, signal);
  if (actual !== expected) {
    throw codedError('checksum_mismatch', 'The downloaded update did not match SHA256SUMS.txt');
  }
}

function bundlePathFromExecutable(executablePath) {
  let current = executablePath;
  while (current && current !== dirname(current)) {
    if (current.toLowerCase().endsWith('.app')) return current;
    current = dirname(current);
  }
  return null;
}

async function stageMacUpdate(dmgPath, workDir) {
  const mountDir = await mkdtemp(join(workDir, 'mount-'));
  let mounted = false;
  try {
    await execFileAsync('hdiutil', [
      'attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mountDir, dmgPath,
    ]);
    mounted = true;
    const appName = (await readdir(mountDir)).find((entry) => entry.toLowerCase().endsWith('.app'));
    if (!appName) throw codedError('install_failed', 'The update DMG does not contain an application bundle');
    const stageDir = join(workDir, 'staged');
    await mkdir(stageDir, { recursive: true });
    const stagedApp = join(stageDir, appName);
    await execFileAsync('ditto', [join(mountDir, appName), stagedApp]);
    return { stagedApp };
  } finally {
    if (mounted) {
      try {
        await execFileAsync('hdiutil', ['detach', mountDir, '-quiet']);
      } catch {
        await execFileAsync('hdiutil', ['detach', mountDir, '-force']).catch(() => {});
      }
    }
  }
}

function spawnDetached(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, ...options });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function launchWindowsInstaller(installerPath, workDir) {
  const quote = (value) => `'${value.replaceAll("'", "''")}'`;
  // Start-Process -Wait also waits for NSIS child processes after the app quits.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  Start-Process -FilePath ${quote(installerPath)} -ArgumentList '--updated', '/S', '--force-run' -WorkingDirectory ${quote(workDir)} -Wait`,
    '} catch { exit 1 }',
    'for ($attempt = 0; $attempt -lt 30; $attempt++) {',
    '  try {',
    `    Remove-Item -LiteralPath ${quote(workDir)} -Recurse -Force -ErrorAction Stop`,
    '    break',
    '  } catch { Start-Sleep -Seconds 1 }',
    '}',
  ].join('\n');
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await spawnDetached(powershell, [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
  ], { cwd: dirname(workDir) });
  setTimeout(() => app.quit(), 500);
}

async function launchMacReplacement(dmgPath, workDir) {
  const destination = bundlePathFromExecutable(process.execPath);
  if (!destination) throw codedError('install_failed', 'Cannot locate the installed Tavern Harness.app bundle');
  try {
    await access(dirname(destination), fsConstants.W_OK);
  } catch {
    throw codedError('permission_denied', 'The application folder is not writable; move Tavern Harness to Applications and try again');
  }
  const { stagedApp } = await stageMacUpdate(dmgPath, workDir);
  const scriptPath = join(workDir, 'install-update.sh');
  const script = buildMacInstallScript({
    pid: process.pid,
    stagedApp,
    destination,
    workDir,
  });
  await writeFile(scriptPath, script, { encoding: 'utf8', mode: 0o700 });
  await chmod(scriptPath, 0o700);
  await spawnDetached('/bin/sh', [scriptPath]);
  setTimeout(() => app.quit(), 500);
}

export async function installDesktopUpdate(version) {
  if (!app.isPackaged) {
    return failure('unsupported', 'Automatic updates are only available in the installed desktop app');
  }
  const targetVersion = normalizeVersion(version);
  if (!targetVersion) return failure('invalid_version', 'Invalid update version');
  if (!isNewerVersion(app.getVersion(), targetVersion)) {
    return failure('invalid_version', 'The requested version is not newer than the current version');
  }
  if (installInProgress) return failure('update_in_progress', 'An update is already in progress');
  const artifact = desktopArtifactName(targetVersion, process.platform, process.arch);
  if (!artifact) return failure('unsupported_platform', `No desktop update is available for ${process.platform}/${process.arch}`);

  installInProgress = true;
  const controller = new AbortController();
  let timer;
  let workDir;
  let handedOff = false;
  try {
    workDir = await mkdtemp(join(tmpdir(), 'tavern-harness-update-'));
    const installerPath = join(workDir, artifact);
    timer = setTimeout(() => controller.abort(codedError('download_timeout', 'Update download timed out')), DOWNLOAD_TIMEOUT_MS);
    sendProgress({ phase: 'downloading', percent: 0 });
    await downloadToFile(releaseAssetUrl(targetVersion, artifact), installerPath, (percent) => {
      sendProgress({ phase: 'downloading', ...(percent == null ? {} : { percent }) });
    }, controller.signal);
    sendProgress({ phase: 'verifying' });
    await verifyChecksum(targetVersion, artifact, installerPath, controller.signal);
    controller.signal.throwIfAborted();
    clearTimeout(timer);
    sendProgress({ phase: 'installing' });
    if (process.platform === 'win32') {
      await launchWindowsInstaller(installerPath, workDir);
    } else if (process.platform === 'darwin') {
      await launchMacReplacement(installerPath, workDir);
    } else {
      throw codedError('unsupported_platform', `No installer is available for ${process.platform}`);
    }
    handedOff = true;
    return { ok: true, restarting: true };
  } catch (error) {
    const cause = controller.signal.aborted ? controller.signal.reason : error;
    controller.abort(cause);
    const code = errorCode(cause);
    sendProgress({ phase: 'error', code, message: errorMessage(cause) });
    return failure(code, errorMessage(cause));
  } finally {
    clearTimeout(timer);
    if (!handedOff) {
      try {
        if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
      } finally {
        installInProgress = false;
      }
    }
  }
}

/** 在创建窗口前注册 IPC；渲染层只需调用 preload 暴露的固定通道。 */
export function registerDesktopUpdater() {
  ipcMain.handle('tavern-updater:check', () => checkForDesktopUpdate());
  ipcMain.handle('tavern-updater:install', (_event, version) => installDesktopUpdate(version));
}
