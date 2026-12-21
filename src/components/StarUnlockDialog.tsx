import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon, Modal } from './shared';
import { useT } from '../core/i18n';
import { useStore } from '../store/store';
import { copyText } from '../core/clipboard';
import type { DeviceCodeGrant } from '../../server/local-service/github-device-flow.mjs';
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
// - 登录分三步：复制验证码 → 打开验证页完成授权 → 开始使用
// - 授权成功后自动点亮星星；没有 Starring 权限时回退到手动点亮页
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

type Phase = 'intro' | 'code' | 'verify' | 'checking' | 'star' | 'success' | 'error';

/** 每个阶段对应的横向页面；同一步骤内的状态切换不翻页。 */
const PAGE_INDEX: Record<Phase, number> = {
  intro: 0,
  code: 1,
  verify: 2,
  checking: 2,
  star: 2,
  error: 2,
  success: 3,
};

/** 第二步页面内会切换的内容；离开时保留最后一次内容，翻页动画才不会出现空白页。 */
const STEP_TWO_PHASES: readonly Phase[] = ['verify', 'checking', 'star', 'error'];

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
  const [error, setError] = useState<UnlockError | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [pageHeight, setPageHeight] = useState<number | null>(null);
  const pageRefs = useRef<Array<HTMLDivElement | null>>([]);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pageIndex = PAGE_INDEX[phase];
  // 第二步页面换成成功页/离开时保留最后内容，翻页动画才不会出现空白页。
  const lastStepTwoPhase = useRef<Phase>('verify');
  if (STEP_TWO_PHASES.includes(phase)) lastStepTwoPhase.current = phase;
  const stepTwoPhase = lastStepTwoPhase.current;

  // 视口高度跟随当前页内容，翻页时同步过渡，避免弹窗高度突跳。
  useLayoutEffect(() => {
    const page = pageRefs.current[pageIndex];
    if (!page) return;
    const sync = () => setPageHeight(page.offsetHeight);
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(page);
    return () => observer.disconnect();
  }, [pageIndex]);

  // 非当前页对键盘与读屏隐藏，避免 Tab 进入不可见按钮。
  useEffect(() => {
    pageRefs.current.forEach((page, index) => {
      if (!page) return;
      if (index === pageIndex) page.removeAttribute('inert');
      else page.setAttribute('inert', '');
    });
  }, [pageIndex]);

  // 翻页后把焦点交给新页面的主操作，键盘操作不会留在已隐藏的按钮上。
  // 必须 preventScroll：新页面还在视口外，聚焦会让浏览器横向滚动视口，破坏 translateX 定位。
  useEffect(() => {
    pageRefs.current[pageIndex]?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true });
    const viewport = viewportRef.current;
    if (viewport) viewport.scrollLeft = 0;
  }, [pageIndex, phase]);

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
      const readStarred = async (): Promise<boolean | 'forbidden'> => {
        try {
          return await isRepoStarred(accessToken);
        } catch (err) {
          // GitHub App 缺少 Starring 权限时无法读取状态：引导用户去仓库页面手动点亮。
          if (err instanceof GithubApiError && err.status === 403) return 'forbidden';
          throw err;
        }
      };
      let starred = await readStarred();
      if (starred === 'forbidden') {
        setStarBlocked(true);
        setPhase('star');
        return;
      }
      if (!starred) {
        // 授权后直接替用户点亮，保持「登录 → 开始使用」的三步流程。
        try {
          await starRepository(accessToken);
        } catch (err) {
          if (err instanceof GithubApiError && (err.status === 403 || err.status === 404)) {
            setStarBlocked(true);
            setPhase('star');
            return;
          }
          setPhase('error');
          setError({ key: 'unlock.starFailed', params: { msg: errorMessage(err) } });
          return;
        }
        starred = await readStarred();
        if (starred === 'forbidden') {
          setStarBlocked(true);
          setPhase('star');
          return;
        }
        if (!starred) {
          setStarBlocked(true);
          setError({ key: 'unlock.notStarred' });
          setPhase('star');
          return;
        }
      }
      markGithubStarUnlocked(login);
      addToast(t('unlock.toastUnlocked'), 'info');
      setPhase('success');
    } catch (err) {
      setPhase('error');
      setError(err instanceof GithubApiError && err.status === 401
        ? { key: 'unlock.tokenExpired' }
        : { key: 'unlock.checkFailed', params: { msg: errorMessage(err) } });
    }
  }, [addToast, t]);

  // 设备码轮询：按 GitHub 给的 interval 拉取，slow_down 时自动放慢。
  useEffect(() => {
    if (phase !== 'verify' || !grant) return;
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
      setCopyFailed(false);
      setPhase('code');
    } catch (err) {
      // 停留在引导页就地显示失败原因，避免滑到无意义的错误页。
      setError({ key: 'unlock.loginFailed', params: { msg: errorMessage(err) } });
    } finally {
      setBusy(false);
    }
  };

  // 局域网 http 不是安全上下文，clipboard API 会失败；copyText 内置 execCommand 兜底。
  const copyCode = async (): Promise<boolean> => {
    if (!grant) return false;
    const copied = await copyText(grant.userCode);
    setCopyFailed(!copied);
    return copied;
  };

  // 第一步：先翻页再复制，复制失败时在第二步提示手动选中。
  const copyAndContinue = () => {
    setPhase('verify');
    void copyCode();
  };

  // 复制要排在打开新标签之前：新标签抢走焦点后，剪贴板写入容易被拒绝。
  const openVerification = async () => {
    if (!grant) return;
    await copyCode();
    openLink(grant.verificationUri);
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
    setCopyFailed(false);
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
        <div className="star-unlock-viewport" ref={viewportRef} style={pageHeight !== null ? { height: pageHeight } : undefined}>
          <div className="star-unlock-track" style={{ transform: `translateX(-${pageIndex * 100}%)` }}>
            <div
              className={`star-unlock-page${pageIndex === 0 ? ' current' : ''}`}
              ref={(el) => { pageRefs.current[0] = el; }}
              aria-hidden={pageIndex !== 0}
            >
              <div className="star-unlock-hero" aria-hidden="true">⭐</div>
              <p className="star-unlock-text">{t('unlock.intro')}</p>
              <ul className="star-unlock-points">
                <li>{t('unlock.pointPrivacy')}</li>
                <li>{t('unlock.pointSupport')}</li>
              </ul>
              {error && <p className="star-unlock-error" role="alert">{t(error.key, error.params)}</p>}
              <div className="star-unlock-actions">
                <button type="button" className="btn btn-primary" data-autofocus disabled={busy} onClick={() => void startLogin()}>
                  {busy ? <span className="spinner spinner-on-primary" /> : <Icon name="star" size={14} />}
                  {t('unlock.login')}
                </button>
                <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
              </div>
            </div>

            <div
              className={`star-unlock-page${pageIndex === 1 ? ' current' : ''}`}
              ref={(el) => { pageRefs.current[1] = el; }}
              aria-hidden={pageIndex !== 1}
            >
              <p className="star-unlock-step">{t('unlock.stepLabel', { current: 1, total: 3 })}</p>
              <p className="star-unlock-text">{t('unlock.deviceHint')}</p>
              <div className="star-unlock-code-row">
                <code className="star-unlock-code">{grant?.userCode}</code>
              </div>
              <p className="star-unlock-hint">{t('unlock.copyStepNote')}</p>
              <div className="star-unlock-actions">
                <button type="button" className="btn btn-primary" data-autofocus onClick={copyAndContinue}>
                  <Icon name="copy" size={13} /> {t('unlock.copyAndContinue')}
                </button>
                <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
              </div>
            </div>

            <div
              className={`star-unlock-page${pageIndex === 2 ? ' current' : ''}`}
              ref={(el) => { pageRefs.current[2] = el; }}
              aria-hidden={pageIndex !== 2}
            >
              <p className="star-unlock-step">{t('unlock.stepLabel', { current: 2, total: 3 })}</p>
              {stepTwoPhase === 'verify' && grant && (
                <>
                  <p className="star-unlock-text">{t('unlock.verifyHint')}</p>
                  <div className="star-unlock-code-row">
                    <code className="star-unlock-code">{grant.userCode}</code>
                  </div>
                  {copyFailed && <p className="star-unlock-hint" role="status">{t('unlock.copyFailed')}</p>}
                  <div className="star-unlock-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-autofocus
                      onClick={() => void openVerification()}
                    >
                      <Icon name="open-in-new" size={13} /> {t('unlock.openGithub')}
                    </button>
                    <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
                  </div>
                </>
              )}
              {stepTwoPhase === 'checking' && (
                <p className="star-unlock-waiting" role="status">
                  <span className="spinner" aria-hidden="true" /> {t('unlock.checking')}
                </p>
              )}
              {stepTwoPhase === 'star' && (
                <>
                  <p className="star-unlock-text">{t('unlock.loggedInAs', { name: username })}</p>
                  <p className="star-unlock-text">{t('unlock.starPrompt')}</p>
                  {starBlocked && <p className="star-unlock-hint">{t('unlock.starPermission')}</p>}
                  {error && <p className="star-unlock-error" role="alert">{t(error.key, error.params)}</p>}
                  <div className="star-unlock-actions">
                    {!starBlocked && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-autofocus
                        disabled={busy}
                        onClick={() => void handleStar()}
                      >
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
              {stepTwoPhase === 'error' && (
                <>
                  <p className="star-unlock-error" role="alert">
                    {error ? t(error.key, error.params) : t('unlock.genericError')}
                  </p>
                  <div className="star-unlock-actions">
                    <button type="button" className="btn btn-primary" data-autofocus onClick={restart}>
                      {t('unlock.retry')}
                    </button>
                    <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
                  </div>
                </>
              )}
            </div>

            <div
              className={`star-unlock-page${pageIndex === 3 ? ' current' : ''}`}
              ref={(el) => { pageRefs.current[3] = el; }}
              aria-hidden={pageIndex !== 3}
            >
              <p className="star-unlock-step">{t('unlock.stepLabel', { current: 3, total: 3 })}</p>
              <div className="star-unlock-success" role="status">
                <div className="star-unlock-success-icon" aria-hidden="true">⭐</div>
                <h3>{t('unlock.successTitle')}</h3>
                <p>{t('unlock.successBody')}</p>
              </div>
              <div className="star-unlock-actions">
                <button type="button" className="btn btn-primary" data-autofocus onClick={onClose}>{t('unlock.done')}</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
