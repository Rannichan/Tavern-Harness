/**
 * 更新检查共用的纯函数与上游查询。
 *
 * 本地服务（npm / Android）和 Electron 主进程（桌面端）都从这里取版本号、
 * Release 地址与安装包文件名，避免三方各自维护一套命名规则。
 * 这里不读 Electron API，也不依赖 Vite，便于直接单测。
 */

export const GITHUB_REPO_OWNER = 'Rannichan';
export const GITHUB_REPO_NAME = 'Tavern-Harness';
export const GITHUB_REPOSITORY_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`;
export const NPM_PACKAGE_NAME = 'tavern-harness';
export const NPM_LATEST_VERSION_URL = `https://registry.npmjs.org/-/package/${NPM_PACKAGE_NAME}/dist-tags`;
export const GITHUB_LATEST_RELEASE_URL = `${GITHUB_REPOSITORY_URL}/releases/latest`;
export const UPDATE_CHECK_PATH = '/api-update/check';
export const NPM_INSTALL_COMMAND = `npm install -g ${NPM_PACKAGE_NAME}@latest`;

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)$/;

/** 只接受本项目发布使用的 vX.Y.Z / X.Y.Z 正式版本号。 */
export function normalizeVersion(value) {
  if (typeof value !== 'string') return null;
  const match = VERSION_PATTERN.exec(value.trim());
  if (!match) return null;
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

/** 返回负数 / 0 / 正数，无法解析的版本按相同处理。 */
export function compareVersions(left, right) {
  const a = normalizeVersion(left);
  const b = normalizeVersion(right);
  if (!a || !b) return 0;
  const leftParts = a.split('.').map(Number);
  const rightParts = b.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
  }
  return 0;
}

export function isNewerVersion(current, latest) {
  return Boolean(normalizeVersion(current)) && compareVersions(latest, current) > 0;
}

export function releaseUrl(version) {
  return `${GITHUB_REPOSITORY_URL}/releases/tag/v${version}`;
}

/**
 * GitHub Release 上传时会自动把资源名里的空格替换成点：
 * 本地构建的 `Tavern Harness Setup 1.2.3-x64.exe` 在下载地址里是
 * `Tavern.Harness.Setup.1.2.3-x64.exe`。SHA256SUMS.txt 仍记录本地原名。
 */
export function githubReleaseAssetName(filename) {
  return filename.replaceAll(' ', '.');
}

export function releaseAssetUrl(version, filename) {
  return `${GITHUB_REPOSITORY_URL}/releases/download/v${version}/${encodeURIComponent(githubReleaseAssetName(filename))}`;
}

/** 与 package.json 的 electron-builder artifactName 保持一致。 */
export function desktopArtifactName(version, platform, arch) {
  if (arch !== 'arm64' && arch !== 'x64') return null;
  if (platform === 'darwin') return `Tavern Harness-${version}-${arch}.dmg`;
  if (platform === 'win32') return `Tavern Harness Setup ${version}-${arch}.exe`;
  return null;
}

/** 与 .github/workflows/android-release.yml 的命名保持一致。 */
export function androidApkAssetName(version) {
  return `Tavern-Harness-${version}-android-arm64.apk`;
}

/** 解析 GitHub Release 兜底文件 SHA256SUMS.txt（支持文件名中含空格）。 */
export function parseChecksums(text) {
  const checksums = new Map();
  if (typeof text !== 'string') return checksums;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());
    if (match) checksums.set(match[2], match[1].toLowerCase());
  }
  return checksums;
}

/** 从 `.../releases/tag/v1.2.3`（或响应头 location）读取正式版本号。 */
export function latestVersionFromReleaseUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const parsed = new URL(url);
    const match = /\/releases\/tag\/([^/]+)\/?$/.exec(parsed.pathname);
    if (!match) return null;
    return normalizeVersion(decodeURIComponent(match[1]));
  } catch {
    return null;
  }
}

function latestVersionFromReleaseResponse(response) {
  return latestVersionFromReleaseUrl(response?.url)
    ?? latestVersionFromReleaseUrl(response?.headers?.get?.('location') ?? '');
}

async function cancelBody(response) {
  try {
    await response?.body?.cancel?.();
  } catch {
    /* 只需要最终 URL，取消失败不影响检查结果 */
  }
}

/**
 * GitHub 的 `/releases/latest` 会 302 到最新正式版本的 tag，不需要 GitHub API，
 * 因此不会消耗匿名 API 的每小时请求额度。
 */
export async function fetchGithubLatestVersion({ fetchImpl = globalThis.fetch, userAgent = `TavernHarness/${NPM_PACKAGE_NAME}`, signal } = {}) {
  const response = await fetchImpl(GITHUB_LATEST_RELEASE_URL, {
    method: 'GET',
    redirect: 'follow',
    signal,
    headers: {
      Accept: 'text/html',
      'Cache-Control': 'no-cache',
      'User-Agent': userAgent,
    },
  });
  if (!response?.ok) {
    throw new Error(`GitHub Releases returned HTTP ${response?.status ?? 0}`);
  }
  const version = latestVersionFromReleaseResponse(response);
  await cancelBody(response);
  if (!version) throw new Error('GitHub Releases did not point to a valid vX.Y.Z tag');
  return version;
}

export async function fetchNpmLatestVersion({ fetchImpl = globalThis.fetch, userAgent = `TavernHarness/${NPM_PACKAGE_NAME}`, signal } = {}) {
  const response = await fetchImpl(NPM_LATEST_VERSION_URL, {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
      'User-Agent': userAgent,
    },
  });
  if (!response?.ok) {
    throw new Error(`npm registry returned HTTP ${response?.status ?? 0}`);
  }
  const payload = await response.json();
  const version = normalizeVersion(payload?.latest);
  if (!version) throw new Error('npm registry did not return a valid latest version');
  return version;
}
