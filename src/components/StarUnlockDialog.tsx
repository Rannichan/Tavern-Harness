import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Icon, Modal } from './shared';
import { useT } from '../core/i18n';
import { useStore } from '../store/store';
import type { DeviceCodeGrant } from '../core/githubDeviceFlow';
import {
  GITHUB_REPO_URL,
  GithubApiError,
  fetchGithubLogin,
  isGithubStarUnlocked,
  isRepoStarred,
  markGithubStarUnlocked,
  pollDeviceToken,
  requestDeviceCode,
  starRepository,
} from '../core/githubStar';

// ============================================================
// 蓄力破甲解锁弹窗（GitHub 登录 + 点亮星星）
// - 全局单例：ChatInput 在首次尝试蓄力破甲时通过 requestStarUnlock() 触发
// - 使用 GitHub App 设备授权流，访问令牌只存在组件内存里，不落盘
// - 点亮成功后写入本地记录，后续不再要求登录
// ============================================================

let dialogOpen = false;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function requestStarUnlock(): void {
  if (dialogOpen) return;
  dialogOpen = true;
  emit();
}

function closeStarUnlock(): void {
  if (!dialogOpen) return;
  dialogOpen = false;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function StarUnlockDialog() {
  const open = useSyncExternalStore(subscribe, () => dialogOpen, () => false);
  return open ? <StarUnlockPanel onClose={closeStarUnlock} /> : null;
}

type Phase = 'intro' | 'device' | 'checking' | 'star' | 'success' | 'error';

interface UnlockError {
  key: string;
  params?: Record<string, string | number>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function StarUnlockPanel({ onClose }: { onClose: () => void }) {
  const t = useT();
  const addToast = useStore((s) => s.addToast);
  const [phase, setPhase] = useState<Phase>(() => (isGithubStarUnlocked() ? 'success' : 'intro'));
  const [grant, setGrant] = useState<DeviceCodeGrant | null>(null);
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [starBlocked, setStarBlocked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<UnlockError | null>(null);

  const openLink = useCallback((url: string) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  }, []);

  const finishWithToken = useCallback(async (accessToken: string) => {
    setToken(accessToken);
    setError(null);
    setPhase('checking');
    try {
      const login = await fetchGithubLogin(accessToken);
      setUsername(login);
      let starred: boolean;
      try {
        starred = await isRepoStarred(accessToken);
      } catch (err) {
        // GitHub App 缺少 Starring 权限时无法读取状态：引导用户去仓库页面手动点亮。
        if (err instanceof GithubApiError && err.status === 403) {
          setStarBlocked(true);
          setPhase('star');
          return;
        }
        throw err;
      }
      if (starred) {
        markGithubStarUnlocked(login);
        addToast(t('unlock.toastUnlocked'), 'info');
        setPhase('success');
        return;
      }
      setPhase('star');
    } catch (err) {
      setPhase('error');
      setError(err instanceof GithubApiError && err.status === 401
        ? { key: 'unlock.tokenExpired' }
        : { key: 'unlock.checkFailed', params: { msg: errorMessage(err) } });
    }
  }, [addToast, t]);

  // 设备码轮询：按 GitHub 给的 interval 拉取，slow_down 时自动放慢。
  useEffect(() => {
    if (phase !== 'device' || !grant) return;
    let cancelled = false;
    let timer: number | undefined;
    let intervalMs = Math.max(5, grant.interval) * 1000;
    const deadline = Date.now() + grant.expiresIn * 1000;
    const poll = async () => {
      if (cancelled) return;
      if (Date.now() >= deadline) {
        setError({ key: 'unlock.expired' });
        setPhase('error');
        return;
      }
      try {
        const result = await pollDeviceToken(grant.deviceCode);
        if (cancelled) return;
        if (result.status === 'authorized') {
          void finishWithToken(result.token);
          return;
        }
        if (result.status === 'slow_down') {
          intervalMs = Math.max(intervalMs + 5000, result.interval * 1000);
        } else if (result.status === 'denied') {
          setError({ key: 'unlock.denied' });
          setPhase('error');
          return;
        } else if (result.status === 'expired') {
          setError({ key: 'unlock.expired' });
          setPhase('error');
          return;
        } else if (result.status === 'error') {
          setError({ key: 'unlock.githubError', params: { msg: result.message } });
          setPhase('error');
          return;
        }
      } catch {
        // 网络抖动不终止流程：保持原节奏继续轮询，验证码过期后再提示。
      }
      timer = window.setTimeout(poll, intervalMs);
    };
    timer = window.setTimeout(poll, intervalMs);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [phase, grant, finishWithToken]);

  const startLogin = async () => {
    setError(null);
    setBusy(true);
    try {
      const next = await requestDeviceCode();
      setGrant(next);
      setPhase('device');
    } catch (err) {
      setPhase('error');
      setError({ key: 'unlock.loginFailed', params: { msg: errorMessage(err) } });
    } finally {
      setBusy(false);
    }
  };

  const copyCode = async () => {
    if (!grant) return;
    try {
      await navigator.clipboard.writeText(grant.userCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* 剪贴板不可用时用户仍可手动输入验证码 */
    }
  };

  const unlockWith = (name: string) => {
    markGithubStarUnlocked(name);
    addToast(t('unlock.toastUnlocked'), 'info');
    setPhase('success');
  };

  const handleStar = async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await starRepository(token);
      const starred = await isRepoStarred(token);
      if (!starred) {
        setStarBlocked(true);
        setError({ key: 'unlock.notStarred' });
        return;
      }
      unlockWith(username);
    } catch (err) {
      if (err instanceof GithubApiError && (err.status === 403 || err.status === 404)) {
        setStarBlocked(true);
        setError({ key: 'unlock.starPermission' });
      } else {
        setError({ key: 'unlock.starFailed', params: { msg: errorMessage(err) } });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const starred = await isRepoStarred(token);
      if (starred) {
        unlockWith(username);
        return;
      }
      setError({ key: 'unlock.notStarred' });
    } catch (err) {
      if (err instanceof GithubApiError && err.status === 403) {
        setStarBlocked(true);
        setError({ key: 'unlock.starPermission' });
      } else {
        setError({ key: 'unlock.checkFailed', params: { msg: errorMessage(err) } });
      }
    } finally {
      setBusy(false);
    }
  };

  const restart = () => {
    setError(null);
    setGrant(null);
    setToken('');
    setUsername('');
    setStarBlocked(false);
    setPhase('intro');
  };

  return (
    <Modal onClose={onClose} size="compact" className="star-unlock-modal">
      <div className="modal-head">
        <span className="typo-dialog-title">{t('unlock.title')}</span>
        <button className="icon-btn" type="button" aria-label={t('common.close')} onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <div className="modal-body star-unlock-body" aria-busy={busy || phase === 'checking'}>
        {phase === 'intro' && (
          <>
            <div className="star-unlock-hero" aria-hidden="true">⭐</div>
            <p className="star-unlock-text">{t('unlock.intro')}</p>
            <ul className="star-unlock-points">
              <li>{t('unlock.pointPrivacy')}</li>
              <li>{t('unlock.pointSupport')}</li>
            </ul>
            {error && <p className="star-unlock-error" role="alert">{t(error.key, error.params)}</p>}
            <div className="star-unlock-actions">
              <button type="button" className="btn btn-primary" autoFocus disabled={busy} onClick={() => void startLogin()}>
                {busy ? <span className="spinner spinner-on-primary" /> : <Icon name="star" size={14} />}
                {t('unlock.login')}
              </button>
              <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
            </div>
          </>
        )}

        {phase === 'device' && grant && (
          <>
            <p className="star-unlock-text">{t('unlock.deviceHint')}</p>
            <div className="star-unlock-code-row">
              <code className="star-unlock-code">{grant.userCode}</code>
              <button type="button" className="btn" onClick={() => void copyCode()}>
                <Icon name={copied ? 'check' : 'copy'} size={13} />
                {copied ? t('unlock.copied') : t('unlock.copy')}
              </button>
            </div>
            <p className="star-unlock-hint">{t('unlock.deviceLinkHint')}</p>
            <div className="star-unlock-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  // 打开 GitHub 前顺手复制验证码，减少手动输入。
                  void copyCode();
                  openLink(grant.verificationUri);
                }}
              >
                <Icon name="open-in-new" size={13} /> {t('unlock.openGithub')}
              </button>
              <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
            </div>
            <p className="star-unlock-waiting" role="status">
              <span className="spinner" aria-hidden="true" /> {t('unlock.waiting')}
            </p>
          </>
        )}

        {phase === 'checking' && (
          <p className="star-unlock-waiting" role="status">
            <span className="spinner" aria-hidden="true" /> {t('unlock.checking')}
          </p>
        )}

        {phase === 'star' && (
          <>
            <p className="star-unlock-text">{t('unlock.loggedInAs', { name: username })}</p>
            <p className="star-unlock-text">{t('unlock.starPrompt')}</p>
            {starBlocked && <p className="star-unlock-hint">{t('unlock.starPermission')}</p>}
            {error && <p className="star-unlock-error" role="alert">{t(error.key, error.params)}</p>}
            <div className="star-unlock-actions">
              {!starBlocked && (
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleStar()}>
                  {busy ? <span className="spinner spinner-on-primary" /> : <Icon name="star" size={14} />}
                  {busy ? t('unlock.starring') : t('unlock.starAction')}
                </button>
              )}
              <button type="button" className="btn" onClick={() => openLink(GITHUB_REPO_URL)}>
                <Icon name="open-in-new" size={13} /> {t('unlock.openRepo')}
              </button>
            </div>
            <div className="star-unlock-secondary">
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => void handleVerify()}>
                {t('unlock.verify')}
              </button>
              {starBlocked && (
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => unlockWith(username)}>
                  {t('unlock.confirmManual')}
                </button>
              )}
            </div>
          </>
        )}

        {phase === 'success' && (
          <>
            <div className="star-unlock-success" role="status">
              <div className="star-unlock-success-icon" aria-hidden="true">⭐</div>
              <h3>{t('unlock.successTitle')}</h3>
              <p>{t('unlock.successBody')}</p>
            </div>
            <div className="star-unlock-actions">
              <button type="button" className="btn btn-primary" onClick={onClose}>{t('unlock.done')}</button>
            </div>
          </>
        )}

        {phase === 'error' && (
          <>
            <p className="star-unlock-error" role="alert">
              {error ? t(error.key, error.params) : t('unlock.genericError')}
            </p>
            <div className="star-unlock-actions">
              <button type="button" className="btn btn-primary" onClick={restart}>{t('unlock.retry')}</button>
              <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
