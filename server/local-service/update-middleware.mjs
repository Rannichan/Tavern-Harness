/**
 * `/api-update/check`：把“哪个版本最新”的判断放在本地服务里。
 *
 * - npm / 浏览器运行方式查 npm 的 latest dist-tag；
 * - Android 查 GitHub Releases 的最新正式版本，并给出 APK 下载地址；
 * - 桌面端由 Electron 主进程自己检查（不受浏览器 CORS 与 npm 渠道影响）。
 */
import {
  NPM_INSTALL_COMMAND,
  UPDATE_CHECK_PATH,
  androidApkAssetName,
  fetchGithubLatestVersion,
  fetchNpmLatestVersion,
  isNewerVersion,
  normalizeVersion,
  releaseAssetUrl,
  releaseUrl,
} from './update-info.mjs';

const CHECK_TIMEOUT_MS = 15_000;

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

/**
 * @param {object} options
 * @param {string} options.version 当前应用版本号
 * @param {NodeJS.Platform | 'android'} [options.platform]
 * @param {string} [options.arch]
 * @param {typeof fetch} [options.fetchImpl] 测试注入
 */
export function createUpdateMiddleware({
  version,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
}) {
  const currentVersion = normalizeVersion(version) ?? String(version);
  const channel = platform === 'android' ? 'github' : 'npm';
  const userAgent = `TavernHarness/${currentVersion}`;

  return (req, res, next) => {
    let pathname;
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      return next();
    }
    if (pathname !== UPDATE_CHECK_PATH) return next();
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, code: 'method_not_allowed', message: 'Method Not Allowed' }, { Allow: 'GET' });
      return;
    }

    void (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
      try {
        const latestVersion = channel === 'github'
          ? await fetchGithubLatestVersion({ fetchImpl, userAgent, signal: controller.signal })
          : await fetchNpmLatestVersion({ fetchImpl, userAgent, signal: controller.signal });
        const hasUpdate = isNewerVersion(currentVersion, latestVersion);
        let installMethod = 'npm';
        if (platform === 'android') installMethod = arch === 'arm64' ? 'apk' : 'manual';
        const result = {
          ok: true,
          currentVersion,
          latestVersion,
          hasUpdate,
          channel,
          installMethod,
          releaseUrl: releaseUrl(latestVersion),
          checkedAt: new Date().toISOString(),
        };
        if (installMethod === 'npm') result.installCommand = NPM_INSTALL_COMMAND;
        if (installMethod === 'apk') {
          result.downloadUrl = releaseAssetUrl(latestVersion, androidApkAssetName(latestVersion));
        }
        sendJson(res, 200, result);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sendJson(res, 502, {
          ok: false,
          code: controller.signal.aborted ? 'update_check_timeout' : 'update_check_failed',
          message,
        });
      } finally {
        clearTimeout(timer);
      }
    })();
  };
}
