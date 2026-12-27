import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

// ============================================================
// 应用更新
// - Electron 桌面端：通过 preload 暴露的 IPC 检查 / 下载 / 安装
// - Android：本地服务查 GitHub Releases，原生插件下载 APK 并调起系统安装
// - npm / 浏览器：本地服务查 npm，界面给出可复制的更新命令
// ============================================================

export type UpdateInstallMethod = 'desktop' | 'apk' | 'npm' | 'manual';

export interface UpdateCheckResult {
  ok: true;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  checkedAt: string;
  releaseUrl: string;
  installMethod: UpdateInstallMethod;
  downloadUrl?: string;
  installCommand?: string;
}

export interface UpdateFailure {
  ok: false;
  code?: string;
  message?: string;
}

export interface UpdaterProgress {
  phase: 'downloading' | 'verifying' | 'installing' | 'error';
  percent?: number;
  code?: string;
  message?: string;
}

interface DesktopUpdaterBridge {
  check(): Promise<UpdateCheckResult | UpdateFailure>;
  install(version: string): Promise<{ ok: true; restarting: true } | UpdateFailure>;
  onProgress(listener: (progress: UpdaterProgress) => void): () => void;
}

interface AndroidUpdaterPlugin {
  downloadAndInstall(options: { url: string }): Promise<{ status: string }>;
  addListener(
    eventName: 'downloadProgress',
    listener: (event: { percent?: number }) => void,
  ): Promise<PluginListenerHandle>;
}

declare global {
  interface Window {
    tavernUpdater?: DesktopUpdaterBridge;
  }
}

export class UpdateError extends Error {
  code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'UpdateError';
    this.code = code;
  }
}

let androidUpdaterPlugin: AndroidUpdaterPlugin | null = null;

function getAndroidUpdaterPlugin(): AndroidUpdaterPlugin {
  androidUpdaterPlugin ??= registerPlugin<AndroidUpdaterPlugin>('AppUpdater');
  return androidUpdaterPlugin;
}

function payloadError(payload: Partial<UpdateFailure> | null, fallback: string): UpdateError {
  return new UpdateError(payload?.message || fallback, payload?.code);
}

async function checkServerUpdates(): Promise<UpdateCheckResult> {
  let response: Response;
  try {
    response = await fetch('/api-update/check', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
  } catch (error) {
    throw new UpdateError(error instanceof Error ? error.message : String(error), 'network_error');
  }
  let payload: UpdateCheckResult | UpdateFailure | null = null;
  try {
    payload = await response.json() as UpdateCheckResult | UpdateFailure;
  } catch {
    /* 下面按 HTTP 状态报错 */
  }
  if (!response.ok || !payload?.ok) {
    throw payloadError(payload && !payload.ok ? payload : null, `HTTP ${response.status}`);
  }
  return payload;
}

/**
 * 桌面安装版走 Electron 主进程；开发态没有安装包时回退到本地服务的 npm 检查，
 * 避免 `npm run desktop:dev` 的设置页变成不可用状态。
 */
export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const bridge = window.tavernUpdater;
  if (bridge) {
    const result = await bridge.check();
    if (result.ok) return result;
    if (result.code !== 'unsupported') throw payloadError(result, 'Update check failed');
  }
  return checkServerUpdates();
}

export async function installDesktopUpdate(version: string): Promise<void> {
  const bridge = window.tavernUpdater;
  if (!bridge) throw new UpdateError('Desktop updater is unavailable', 'unsupported');
  const result = await bridge.install(version);
  if (!result.ok) throw payloadError(result, 'Update install failed');
}

/** 订阅桌面主进程的下载 / 校验 / 安装进度，返回取消订阅函数。 */
export function subscribeUpdaterProgress(listener: (progress: UpdaterProgress) => void): () => void {
  return window.tavernUpdater?.onProgress(listener) ?? (() => {});
}

export async function installAndroidUpdate(
  info: UpdateCheckResult,
  onProgress?: (percent: number) => void,
): Promise<'installer_opened'> {
  if (!info.downloadUrl) throw new UpdateError('Missing APK download URL', 'invalid_response');
  const plugin = getAndroidUpdaterPlugin();
  let listener: PluginListenerHandle | null = null;
  if (onProgress) {
    listener = await plugin.addListener('downloadProgress', (event) => {
      if (typeof event?.percent === 'number') onProgress(Math.max(0, Math.min(100, event.percent)));
    });
  }
  try {
    await plugin.downloadAndInstall({ url: info.downloadUrl });
    return 'installer_opened';
  } catch (error) {
    const failure = error as { message?: string; code?: string };
    throw new UpdateError(failure?.message || String(error), failure?.code);
  } finally {
    await listener?.remove().catch(() => {});
  }
}
