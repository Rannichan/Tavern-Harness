import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { useT } from '../core/i18n';
import { copyText } from '../core/clipboard';
import {
  checkForUpdates,
  installAndroidUpdate,
  installDesktopUpdate,
  subscribeUpdaterProgress,
  UpdateError,
  type UpdateCheckResult,
  type UpdaterProgress,
} from '../core/updates';
import { useStore } from '../store/store';
import { Icon } from './shared';

type UpdateUiState =
  | { kind: 'idle' }
  | { kind: 'latest'; info: UpdateCheckResult }
  | { kind: 'available'; info: UpdateCheckResult }
  | {
      kind: 'installing';
      info: UpdateCheckResult;
      phase: UpdaterProgress['phase'] | 'waiting';
      percent?: number;
    }
  | { kind: 'error'; message: string; info: UpdateCheckResult };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return error instanceof UpdateError ? error.code : undefined;
}

/**
 * 设置 → 关于 → 应用更新。
 *
 * 进入设置时自动检查一次；自动检查失败保持安静。手动检查失败用 toast 提示。
 */
export const UpdateSettingsSection = () => {
  const t = useT();
  const addToast = useStore((state) => state.addToast);
  const [state, setState] = useState<UpdateUiState>({ kind: 'idle' });
  const [checking, setChecking] = useState(false);
  const autoCheckStarted = useRef(false);
  const checkInFlight = useRef(false);

  const runCheck = useCallback(async (silent = false) => {
    if (checkInFlight.current) return;
    checkInFlight.current = true;
    setChecking(true);
    try {
      const info = await checkForUpdates();
      setState(info.hasUpdate ? { kind: 'available', info } : { kind: 'latest', info });
    } catch (error) {
      if (!silent) addToast(t('settings.updateFailed', { message: errorMessage(error) }), 'error');
    } finally {
      checkInFlight.current = false;
      setChecking(false);
    }
  }, [addToast, t]);

  useEffect(() => {
    if (autoCheckStarted.current) return;
    autoCheckStarted.current = true;
    void runCheck(true);
  }, [runCheck]);

  useEffect(() => subscribeUpdaterProgress((progress) => {
    setState((previous) => {
      if (previous.kind !== 'installing' || previous.info.installMethod !== 'desktop') return previous;
      if (progress.phase === 'error') {
        return { kind: 'error', message: progress.message || 'Update install failed', info: previous.info };
      }
      return {
        ...previous,
        phase: progress.phase,
        ...(progress.percent == null ? {} : { percent: progress.percent }),
      };
    });
  }), []);

  const copyCommand = async (command: string) => {
    const copied = await copyText(command);
    addToast(t(copied ? 'toast.copied' : 'toast.copyFailed'), copied ? 'info' : 'error');
  };

  const install = async () => {
    if (checking || state.kind !== 'available') return;
    const info = state.info;
    if (info.installMethod === 'desktop') {
      setState({ kind: 'installing', info, phase: 'downloading', percent: 0 });
      try {
        await installDesktopUpdate(info.latestVersion);
      } catch (error) {
        setState({ kind: 'error', message: errorMessage(error), info });
      }
    } else if (info.installMethod === 'apk') {
      setState({ kind: 'installing', info, phase: 'downloading', percent: 0 });
      try {
        await installAndroidUpdate(info, (percent) => {
          setState((previous) => previous.kind === 'installing'
            ? { ...previous, percent }
            : previous);
        });
        setState((previous) => previous.kind === 'installing'
          ? { ...previous, phase: 'waiting' }
          : previous);
      } catch (error) {
        const message = errorCode(error) === 'INSTALL_PERMISSION_REQUIRED'
          ? t('settings.updateAndroidPermission')
          : errorMessage(error);
        setState({ kind: 'error', message, info });
      }
    }
  };

  const busy = checking
    || (state.kind === 'installing' && state.phase !== 'waiting');
  const info = state.kind === 'available' || state.kind === 'installing' || state.kind === 'latest' || state.kind === 'error'
    ? state.info
    : undefined;
  const isAndroidNative = Capacitor.getPlatform() === 'android';

  const phaseText = (phase: UpdaterProgress['phase'] | 'waiting', percent?: number): string => {
    if (phase === 'downloading') {
      return typeof percent === 'number'
        ? t('settings.updateDownloadingPercent', { percent })
        : t('settings.updateDownloading');
    }
    if (phase === 'verifying') return t('settings.updateVerifying');
    if (phase === 'waiting') return t('settings.updateWaiting');
    return t('settings.updateInstalling');
  };

  return (
    <div className="list-item about-card settings-update-section">
      <div className="about-card-header">
        <h3>{t('settings.updateTitle')}</h3>
        <p className="settings-reset-desc">{t('settings.updateDesc')}</p>

        {state.kind === 'latest' && (
          <div className="update-result" data-tone="ok" role="status">
            <div className="update-result-title">
              <Icon name="check" size={14} />
              {t('settings.updateLatest', { version: state.info.currentVersion })}
            </div>
          </div>
        )}

        {state.kind === 'error' && (
          <div className="update-result" data-tone="error" role="alert">
            <div className="update-result-title">
              <Icon name="x" size={14} />
              {t('settings.updateInstallFailed', { message: state.message })}
            </div>
          </div>
        )}

        {(state.kind === 'available' || state.kind === 'installing') && info && (
          <div className="update-result" data-tone="available">
            <div className="update-result-head">
              <div className="update-result-title">
                <span className="update-available-dot" aria-hidden="true" />
                {t('settings.updateAvailable', { version: info.latestVersion })}
              </div>
              <a
                className="update-release-link"
                href={info.releaseUrl}
                target="_blank"
                rel="noreferrer"
              >
                {t('settings.updateViewRelease')}
                <Icon name="open-in-new" size={12} />
              </a>
            </div>

            {info.installMethod === 'desktop' && (
              <>
                <p className="update-result-desc">{t('settings.updateDesktopHint')}</p>
                {state.kind === 'available' && (
                  <div className="update-actions">
                    <button type="button" className="btn btn-primary" aria-disabled={busy} onClick={() => { if (!busy) void install(); }}>
                      <Icon name="download" size={14} /> {t('settings.updateInstall')}
                    </button>
                  </div>
                )}
                {state.kind === 'installing' && (
                  <div className="update-progress-block" role="status">
                    <div className="update-result-desc update-progress-label">
                      {state.phase === 'downloading' && <span className="spinner" style={{ width: 11, height: 11 }} />}
                      {phaseText(state.phase, state.percent)}
                    </div>
                    {typeof state.percent === 'number' && state.phase === 'downloading' && (
                      <div className="update-progress" aria-hidden="true">
                        <i style={{ width: `${state.percent}%` }} />
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {info.installMethod === 'apk' && (
              <>
                <p className="update-result-desc">{t('settings.updateAndroidHint')}</p>
                {state.kind === 'available' && (
                  <div className="update-actions">
                    {isAndroidNative ? (
                      <button type="button" className="btn btn-primary" aria-disabled={busy} onClick={() => { if (!busy) void install(); }}>
                        <Icon name="download" size={14} /> {t('settings.updateInstall')}
                      </button>
                    ) : (
                      <a className="btn btn-primary" href={info.downloadUrl} target="_blank" rel="noreferrer">
                        <Icon name="download" size={14} /> {t('settings.updateDownloadApk')}
                      </a>
                    )}
                  </div>
                )}
                {state.kind === 'installing' && (
                  <div className="update-progress-block" role="status">
                    <div className="update-result-desc update-progress-label">
                      {state.phase === 'downloading' && <span className="spinner" style={{ width: 11, height: 11 }} />}
                      {phaseText(state.phase, state.percent)}
                    </div>
                    {typeof state.percent === 'number' && state.phase === 'downloading' && (
                      <div className="update-progress" aria-hidden="true">
                        <i style={{ width: `${state.percent}%` }} />
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {info.installMethod === 'npm' && (
              <>
                <p className="update-result-desc">{t('settings.updateNpmHint')}</p>
                <div className="update-command">
                  <code>{info.installCommand}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void copyCommand(info.installCommand ?? '')}
                  >
                    <Icon name="copy" size={12} /> {t('settings.updateCopy')}
                  </button>
                </div>
              </>
            )}

            {info.installMethod === 'manual' && (
              <>
                <p className="update-result-desc">{t('settings.updateManualHint')}</p>
                <div className="update-actions">
                  <a className="btn btn-primary" href={info.releaseUrl} target="_blank" rel="noreferrer">
                    <Icon name="open-in-new" size={14} /> {t('settings.updateDownloadPage')}
                  </a>
                </div>
              </>
            )}
          </div>
        )}
      </div>
      <div className="about-card-body">
        <div className="about-card-actions">
          <button
            type="button"
            className="btn btn-sm settings-update-check"
            aria-busy={checking}
            aria-disabled={busy}
            onClick={() => { if (!busy) void runCheck(); }}
          >
            <Icon name="refresh" size={14} />
            {t('settings.updateCheck')}
          </button>
        </div>
      </div>
    </div>
  );
};
