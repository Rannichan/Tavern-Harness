import { useCallback, useEffect, useState } from 'react';
import { clearRawLogs, getStorageUsage, type StorageUsage } from '../db/database';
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

/** 设置 → 关于：数据库储存占用与原始日志清理。 */
export function StorageUsageCard() {
  const t = useT();
  const addToast = useStore((state) => state.addToast);
  const clearLoadedRawLogs = useStore((state) => state.clearLoadedRawLogs);
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);

  const loadUsage = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getStorageUsage();
      setUsage(next);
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

  const rawPercent = usage && usage.totalBytes > 0
    ? Math.min(100, Math.max(0, (usage.rawLogBytes / usage.totalBytes) * 100))
    : 0;
  const otherPercent = 100 - rawPercent;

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
    } catch (clearError) {
      addToast(t('settings.storageCleanupFailed', { message: errorMessage(clearError) }), 'error');
      // 压缩阶段失败时删除已经提交；重新读取一次，避免继续展示旧占用或旧计数。
      await loadUsage();
    } finally {
      setClearing(false);
    }
  };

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
              <strong>{formatStorageBytes(usage.totalBytes)}</strong>
            </div>
            <div
              className="storage-usage-bar"
              role="img"
              aria-label={t('settings.storageAria', {
                raw: formatStorageBytes(usage.rawLogBytes),
                other: formatStorageBytes(usage.otherBytes),
              })}
            >
              {rawPercent > 0 && <span className="storage-usage-raw" style={{ width: `${rawPercent}%` }} />}
              {otherPercent > 0 && <span className="storage-usage-other" style={{ width: `${otherPercent}%` }} />}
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
            </div>
          </>
        )}
        <div className="about-card-actions">
          <button
            className="btn btn-sm"
            disabled={loading || clearing}
            onClick={() => void loadUsage()}
          >
            <Icon name="refresh" size={13} /> {t('settings.storageRefresh')}
          </button>
          <button
            className="btn btn-sm btn-danger"
            disabled={!usage || usage.rawLogCount === 0 || loading || clearing}
            onClick={() => setShowConfirm(true)}
          >
            <Icon name="trash" size={14} /> {t('settings.storageClear')}
          </button>
        </div>
        <p className="storage-usage-note">{t('settings.storageNote')}</p>
      </div>

      {showConfirm && usage && usage.rawLogCount > 0 && (
        <Modal onClose={() => !clearing && setShowConfirm(false)} size="compact">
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
