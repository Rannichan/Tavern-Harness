import { useCallback, useEffect, useState } from 'react';
import { clearRawLogs, getStorageUsage, reclaimStorageSpace, type StorageUsage } from '../db/database';
import { getAndroidAppStorageStats, type NativeAppStorageStats } from '../core/appStorage';
import { useT } from '../core/i18n';
import { useStore } from '../store/store';
import { Icon, Modal } from './shared';

function formatStorageBytes(bytes: number): string {
  let value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  if (unitIndex === 0) return `${Math.round(value)} ${units[unitIndex]}`;
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unitIndex]}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 设置 → 关于：应用数据 / 数据库储存占用、空间回收与原始日志清理。 */
export function StorageUsageCard() {
  const t = useT();
  const addToast = useStore((state) => state.addToast);
  const clearLoadedRawLogs = useStore((state) => state.clearLoadedRawLogs);
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [nativeStats, setNativeStats] = useState<NativeAppStorageStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [reclaiming, setReclaiming] = useState(false);

  const loadUsage = useCallback(async () => {
    setLoading(true);
    try {
      const [next, native] = await Promise.all([
        getStorageUsage(),
        getAndroidAppStorageStats(),
      ]);
      setUsage(next);
      setNativeStats(native);
      setError(null);
      if (next.rawLogCount === 0) setShowConfirm(false);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  const handleClear = async () => {
    setClearing(true);
    try {
      const result = await clearRawLogs();
      setUsage(result.usage);
      setShowConfirm(false);
      clearLoadedRawLogs();
      addToast(t('settings.storageCleanedToast', {
        count: result.clearedLogs,
        size: formatStorageBytes(result.freedBytes),
      }));
      // 清理后重新读取，让 Android 端的系统口径占用同步刷新。
      void loadUsage();
    } catch (clearError) {
      addToast(t('settings.storageCleanupFailed', { message: errorMessage(clearError) }), 'error');
      // 压缩阶段失败时删除已经提交；重新读取一次，避免继续展示旧占用或旧计数。
      await loadUsage();
    } finally {
      setClearing(false);
    }
  };

  const handleReclaim = async () => {
    setReclaiming(true);
    try {
      const result = await reclaimStorageSpace();
      setUsage(result.usage);
      addToast(t('settings.storageReclaimedToast', {
        size: formatStorageBytes(result.freedBytes),
      }));
      void loadUsage();
    } catch (reclaimError) {
      addToast(t('settings.storageReclaimFailed', { message: errorMessage(reclaimError) }), 'error');
      await loadUsage();
    } finally {
      setReclaiming(false);
    }
  };

  const hasNativeStats = nativeStats != null;
  const updatePackageBytes = nativeStats?.updatePackageBytes ?? 0;
  const cacheBytes = nativeStats?.cacheBytes ?? 0;
  const reclaimableBytes = usage ? Math.max(0, usage.databaseBytes - usage.totalBytes) : 0;
  const measuredBytes = usage ? usage.measuredBytes + updatePackageBytes : 0;
  const appDataBytes = usage ? Math.max(measuredBytes, nativeStats?.dataBytes ?? 0) : 0;
  const accountedBytes = usage ? usage.databaseBytes + usage.filesBytes + updatePackageBytes : 0;
  const otherAppBytes = usage ? Math.max(0, appDataBytes - accountedBytes) : 0;
  const percentOfAppData = (bytes: number): number => (
    appDataBytes > 0 ? Math.min(100, Math.max(0, (bytes / appDataBytes) * 100)) : 0
  );

  const rawPercent = usage ? percentOfAppData(usage.rawLogBytes) : 0;
  const otherPercent = usage ? percentOfAppData(usage.otherBytes) : 0;
  const reclaimablePercent = percentOfAppData(reclaimableBytes);
  const filesPercent = usage ? percentOfAppData(usage.filesBytes) : 0;
  const updatePercent = percentOfAppData(updatePackageBytes);
  const otherAppPercent = percentOfAppData(otherAppBytes);
  const busy = loading || clearing || reclaiming;

  return (
    <>
      <div className="list-item about-card storage-usage-card">
        <h3>{t('settings.storageTitle')}</h3>
        <p className="settings-reset-desc">{t('settings.storageDesc')}</p>

        {error && (
          <div className="storage-usage-error" role="alert">
            <span>{t('settings.storageError', { message: error })}</span>
            <button className="btn btn-sm" disabled={loading} onClick={() => void loadUsage()}>
              {t('settings.storageRetry')}
            </button>
          </div>
        )}

        {loading && !usage && !error ? (
          <div className="storage-usage-loading" role="status">
            <span className="spinner" style={{ width: 11, height: 11 }} />
            {t('settings.storageLoading')}
          </div>
        ) : usage && (
          <>
            <div className="storage-usage-summary">
              <span>{t('settings.storageUsed')}</span>
              <strong>{formatStorageBytes(appDataBytes)}</strong>
            </div>
            <div
              className="storage-usage-bar"
              role="img"
              aria-label={t('settings.storageAria', {
                total: formatStorageBytes(appDataBytes),
                raw: formatStorageBytes(usage.rawLogBytes),
                other: formatStorageBytes(usage.otherBytes),
                reclaimable: formatStorageBytes(reclaimableBytes),
                files: formatStorageBytes(usage.filesBytes),
                update: formatStorageBytes(updatePackageBytes),
                otherApp: formatStorageBytes(otherAppBytes),
                cache: formatStorageBytes(cacheBytes),
              })}
            >
              {rawPercent > 0 && <span className="storage-usage-raw" style={{ width: `${rawPercent}%` }} />}
              {otherPercent > 0 && <span className="storage-usage-other" style={{ width: `${otherPercent}%` }} />}
              {reclaimablePercent > 0 && (
                <span className="storage-usage-reclaimable" style={{ width: `${reclaimablePercent}%` }} />
              )}
              {filesPercent > 0 && <span className="storage-usage-files" style={{ width: `${filesPercent}%` }} />}
              {updatePercent > 0 && <span className="storage-usage-update" style={{ width: `${updatePercent}%` }} />}
              {otherAppPercent > 0 && (
                <span className="storage-usage-otherapp" style={{ width: `${otherAppPercent}%` }} />
              )}
            </div>
            <div className="storage-usage-legend">
              <div className="storage-usage-legend-row">
                <i className="storage-usage-dot raw" aria-hidden="true" />
                <span>{t('settings.storageRawLogs')}</span>
                <span className="storage-usage-legend-count">
                  {t('settings.storageLogCount', { count: usage.rawLogCount })}
                </span>
                <strong className="storage-usage-legend-value">{formatStorageBytes(usage.rawLogBytes)}</strong>
              </div>
              <div className="storage-usage-legend-row">
                <i className="storage-usage-dot other" aria-hidden="true" />
                <span>{t('settings.storageOther')}</span>
                <strong className="storage-usage-legend-value">{formatStorageBytes(usage.otherBytes)}</strong>
              </div>
              <div className="storage-usage-legend-row">
                <i className="storage-usage-dot reclaimable" aria-hidden="true" />
                <span>{t('settings.storageReclaimable')}</span>
                <strong className="storage-usage-legend-value">{formatStorageBytes(reclaimableBytes)}</strong>
              </div>
              <div className="storage-usage-legend-row">
                <i className="storage-usage-dot files" aria-hidden="true" />
                <span>{t('settings.storageFiles')}</span>
                <strong className="storage-usage-legend-value">{formatStorageBytes(usage.filesBytes)}</strong>
              </div>
              {hasNativeStats && (
                <>
                  <div className="storage-usage-legend-row">
                    <i className="storage-usage-dot update" aria-hidden="true" />
                    <span>{t('settings.storageUpdatePackage')}</span>
                    <strong className="storage-usage-legend-value">{formatStorageBytes(updatePackageBytes)}</strong>
                  </div>
                  {otherAppBytes > 0 && (
                    <div className="storage-usage-legend-row">
                      <i className="storage-usage-dot otherapp" aria-hidden="true" />
                      <span>{t('settings.storageOtherApp')}</span>
                      <strong className="storage-usage-legend-value">{formatStorageBytes(otherAppBytes)}</strong>
                    </div>
                  )}
                  <div className="storage-usage-legend-row">
                    <i className="storage-usage-dot cache" aria-hidden="true" />
                    <span>{t('settings.storageCache')}</span>
                    <strong className="storage-usage-legend-value">{formatStorageBytes(cacheBytes)}</strong>
                  </div>
                </>
              )}
            </div>
          </>
        )}
        <div className="about-card-actions">
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() => void loadUsage()}
          >
            <Icon name="refresh" size={13} /> {t('settings.storageRefresh')}
          </button>
          <button
            className="btn btn-sm"
            disabled={busy || !usage || reclaimableBytes <= 0}
            onClick={() => void handleReclaim()}
          >
            {reclaiming
              ? <span className="spinner" style={{ width: 11, height: 11 }} />
              : <Icon name="sparkles" size={13} />}
            {reclaiming ? t('settings.storageReclaiming') : t('settings.storageReclaim')}
          </button>
          <button
            className="btn btn-sm btn-danger"
            disabled={busy || !usage || usage.rawLogCount === 0}
            onClick={() => setShowConfirm(true)}
          >
            <Icon name="trash" size={14} /> {t('settings.storageClear')}
          </button>
        </div>
        <p className="storage-usage-note">{t('settings.storageNote')}</p>
      </div>

      {showConfirm && usage && usage.rawLogCount > 0 && (
        <Modal onClose={() => !clearing && !reclaiming && setShowConfirm(false)} size="compact">
          <div className="modal-head">
            <span className="typo-dialog-title">{t('settings.storageCleanupTitle')}</span>
            <button
              className="icon-btn"
              disabled={clearing}
              aria-label={t('common.close')}
              onClick={() => setShowConfirm(false)}
            >
              <Icon name="x" />
            </button>
          </div>
          <div className="modal-body">
            {t('settings.storageCleanupConfirm', {
              count: usage.rawLogCount,
              size: formatStorageBytes(usage.rawLogBytes),
            })}
          </div>
          <div className="modal-foot">
            <button className="btn" disabled={clearing} onClick={() => setShowConfirm(false)}>
              {t('common.cancel')}
            </button>
            <button className="btn btn-danger" disabled={clearing} onClick={() => void handleClear()}>
              {clearing && <span className="spinner" style={{ width: 11, height: 11 }} />}
              <Icon name="trash" size={13} />
              {clearing ? t('settings.storageCleaning') : t('settings.storageCleanupBtn')}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
