import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { Capacitor } from '@capacitor/core';
import { useStore, type ActiveView } from './store/store';
import { Sidebar } from './components/Sidebar';
import { ChatView, ChatInput, MessageMenu, TurnQueuePanel } from './components/ChatView';
import { ViewLoading } from './components/ViewLoading';
import { Dashboard } from './components/Dashboard';
import { NewSessionMenu } from './components/NewSessionMenu';
import { ConfirmationDialog } from './components/ConfirmationDialog';
import { FileDisplayModal } from './components/FileDisplayModal';
import { WorkspaceFileManagerModal } from './components/WorkspaceFileManagerModal';
import { Toasts } from './components/Toasts';
import { Snowfall } from './components/Snowfall';
import { AchievementModal, showAchievementUnlock } from './components/AchievementModal';
import { WelcomeGuide } from './components/WelcomeGuide';
import { StarUnlockDialog } from './components/StarUnlockDialog';
import { GameplayExportModal, GameplayImportModal } from './components/GameplayDialogs';
import { ManualChapterFourGuide, ManualChapterThreeGuide, ManualChapterTwoGuide, OpeningGuide } from './components/OpeningGuide';
import { Icon, SessionVisual, Modal } from './components/shared';
import type { NpcCharacter } from './types/models';
import { registerUnlockDispatcher } from './core/achievements';
import { useT } from './core/i18n';
import { shouldMountLazyView } from './core/lazyViews';
import { hasBackHandler, resolveAndroidBackAction, runBackHandlers } from './core/backNavigation';
import './theme/chat.css';
import './theme/views.css';

/** 启动遮罩淡出的目标时长。 */
const STARTUP_REVEAL_MS = 360;
const STARTUP_REVEAL_REDUCED_MS = 200;
/**
 * 淡出至少保留的帧数。主界面首次绘制可能占用主线程数百毫秒，若只按时间推进，
 * 浏览器画出第一帧可用的淡出帧时动画已经结束（部分机型因此完全看不到过渡）；
 * 用帧数兜底后，即使掉帧也会保留足够多的可见淡出帧。
 */
const STARTUP_REVEAL_MIN_FRAMES = 30;
const STARTUP_REVEAL_REDUCED_MIN_FRAMES = 12;
/** 字体加载迟迟未结束时的兜底，避免启动遮罩一直不淡出。 */
const STARTUP_FONT_WAIT_MS = 400;
const CharactersView = lazy(() => import('./components/CharactersView').then((module) => ({ default: module.CharactersView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((module) => ({ default: module.SettingsView })));
const StatsView = lazy(() => import('./components/StatsView').then((module) => ({ default: module.StatsView })));

function formatContextTokens(tokens: number): string {
  return `${(tokens / 1_000).toFixed(1)}K`;
}

function ChatLoadingPlaceholder({ session }: { session: import('./types/models').ChatSession }) {
  const npcs = useStore((s) => s.npcs);
  const t = useT();
  const npc = session.associatedId != null ? npcs.find((item) => item.id === session.associatedId) : null;

  return (
    <div className="chat-scroll" aria-busy="true">
      <div className="chat-col">
        <div className="empty-state fade-up">
          <div className="big">🫖</div>
          <div>
            {session.mode === 'STANDARD' && <><b>{t('chat.emptyStandardTitle')}</b><br />{t('chat.emptyStandardSub')}</>}
            {session.mode === 'NPC' && <><b>{t('chat.emptyNpcTitle', { name: npc?.name ?? t('chat.speakerChar') })}</b><br />{npc?.greeting}</>}
            {session.mode === 'GROUP' && <><b>{t('chat.emptyGroupTitle')}</b><br />{t('chat.emptyGroupSub')}</>}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [takingControl, setTakingControl] = useState(false);
  const initStatus = useStore((s) => s.initStatus);
  const initError = useStore((s) => s.initError);
  const [startupCovering, setStartupCovering] = useState(false);
  const startupOverlayRef = useRef<HTMLDivElement>(null);
  const [previousInitStatus, setPreviousInitStatus] = useState(initStatus);
  if (previousInitStatus !== initStatus) {
    const wasLoading = previousInitStatus === 'loading';
    setPreviousInitStatus(initStatus);
    // 在渲染阶段记录这次“loading → ready”的切换，让首帧就有遮罩盖住主界面，
    // 避免先提交一帧主界面再出现遮罩造成闪烁。
    if (wasLoading && initStatus === 'ready') setStartupCovering(true);
  }
  const addToast = useStore((s) => s.addToast);
  const readOnly = useStore((s) => s.readOnly);
  const init = useStore((s) => s.init);
  const syncControlState = useStore((s) => s.syncControlState);
  const takeOverControl = useStore((s) => s.takeOverControl);
  const activeView = useStore((s) => s.activeView);
  const [mountedViews, setMountedViews] = useState<ActiveView[]>([activeView]);
  useEffect(() => {
    setMountedViews((current) => current.includes(activeView) ? current : [...current, activeView]);
  }, [activeView]);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const [mobileTopbarHidden, setMobileTopbarHidden] = useState(false);
  const [renderedSessionId, setRenderedSessionId] = useState<number | null>(activeSessionId);
  const sessions = useStore((s) => s.sessions);
  const messages = useStore((s) => s.messages);
  const contextCompressions = useStore((s) => s.contextCompressions);
  const participants = useStore((s) => s.participants);
  const isStreaming = useStore((s) => s.streaming.sessionId != null);
  const t = useT();

  useEffect(() => {
    registerUnlockDispatcher(async (achievement, total) => {
      await useStore.getState().refreshAchievements();
      showAchievementUnlock(achievement, total);
    });
    return () => registerUnlockDispatcher(() => {});
  }, []);

  useEffect(() => {
    init();
  }, [init]);

  useEffect(() => {
    if (!startupCovering) return;
    const overlay = startupOverlayRef.current;
    if (!overlay) return;
    let cancelled = false;
    let frameId = 0;
    let fontTimer = 0;

    const startFade = () => {
      if (cancelled) return;
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const duration = reducedMotion ? STARTUP_REVEAL_REDUCED_MS : STARTUP_REVEAL_MS;
      const minFrames = reducedMotion ? STARTUP_REVEAL_REDUCED_MIN_FRAMES : STARTUP_REVEAL_MIN_FRAMES;
      let startedAt = 0;
      let frames = 0;
      const step = (now: number) => {
        if (cancelled) return;
        if (startedAt === 0) startedAt = now;
        frames += 1;
        // 进度同时受真实时长和已绘制帧数限制：主线程繁忙掉帧时不会在用户
        // 看不到的帧里把淡出跑完，保证过渡在屏幕上真实可见。
        const progress = Math.min(1, (now - startedAt) / duration, frames / minFrames);
        overlay.style.opacity = String(1 - progress);
        if (progress >= 1) {
          setStartupCovering(false);
          return;
        }
        frameId = window.requestAnimationFrame(step);
      };
      frameId = window.requestAnimationFrame(step);
    };

    const waitForFonts = () => {
      if (cancelled) return;
      const fonts = document.fonts;
      if (!fonts || fonts.status !== 'loading') {
        startFade();
        return;
      }
      let settled = false;
      const begin = () => {
        if (settled || cancelled) return;
        settled = true;
        window.clearTimeout(fontTimer);
        startFade();
      };
      fontTimer = window.setTimeout(begin, STARTUP_FONT_WAIT_MS);
      void fonts.ready.then(begin);
    };

    // 先让主界面和遮罩真正提交并绘制一帧，再开始逐帧淡出。
    frameId = window.requestAnimationFrame(() => {
      frameId = window.requestAnimationFrame(waitForFonts);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(fontTimer);
    };
  }, [startupCovering]);

  // Android 硬件 / 手势返回：逐层关闭浮动 UI，再退出子页面。
  // 只有回到主页面（chat 视图且未打开会话）时才真正退出应用。
  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;
    let disposed = false;
    let registered: { remove: () => Promise<void> } | null = null;
    void CapacitorApp.addListener('backButton', () => {
      const state = useStore.getState();
      const action = resolveAndroidBackAction({
        hasPendingConfirmation: Boolean(state.pendingConfirmation),
        hasOverlay: hasBackHandler(),
        activeDisplayCount: state.activeDisplays.length,
        activeView: state.activeView,
        activeSessionId: state.activeSessionId,
      });
      switch (action) {
        case 'reject-confirmation':
          state.resolveConfirmation(false);
          break;
        case 'close-overlay':
          runBackHandlers();
          break;
        case 'close-display':
          state.closeActiveDisplay(state.activeDisplays[state.activeDisplays.length - 1]);
          break;
        case 'show-chat':
          state.setActiveView('chat');
          break;
        case 'show-home':
          state.setActiveSession(null);
          break;
        case 'exit':
          void CapacitorApp.exitApp();
          break;
      }
    }).then((listener) => {
      if (disposed) void listener.remove();
      else registered = listener;
    }).catch((error) => {
      console.error('Failed to register Android back button listener', error);
    });
    return () => {
      disposed = true;
      if (registered) void registered.remove();
      registered = null;
    };
  }, []);

  useEffect(() => {
    if (readOnly) return;
    const timer = window.setInterval(() => void syncControlState(), 1_000);
    return () => window.clearInterval(timer);
  }, [readOnly, syncControlState]);

  useEffect(() => {
    if (!isStreaming) return;
    const confirmLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', confirmLeave);
    return () => window.removeEventListener('beforeunload', confirmLeave);
  }, [isStreaming]);

  // iOS 没有 Android 前台服务那样的后台持续执行能力：切到后台后进程会被挂起。
  // 生成期间阻止自动锁屏，尽量让用户留在前台完成这一回合；离开页面时恢复系统休眠。
  useEffect(() => {
    if (Capacitor.getPlatform() !== 'ios' || !isStreaming) return;
    void KeepAwake.keepAwake().catch((error) => {
      console.warn('Failed to keep the screen awake while generating', error);
    });
    return () => {
      void KeepAwake.allowSleep().catch((error) => {
        console.warn('Failed to restore automatic screen lock', error);
      });
    };
  }, [isStreaming]);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const sessionParticipants = activeSessionId != null ? (participants[activeSessionId] ?? []) : [];
  const isStreamingSession = useStore((s) => s.streaming.sessionId === activeSessionId);

  useEffect(() => {
    if (activeSessionId == null || messages[activeSessionId] !== undefined) {
      setRenderedSessionId(activeSessionId);
    }
  }, [activeSessionId, messages]);

  useEffect(() => {
    setMobileTopbarHidden(false);
  }, [activeView, activeSessionId]);

  const renderedSession = sessions.find((s) => s.id === renderedSessionId) ?? null;
  const renderedSessionMessages = renderedSessionId != null ? (messages[renderedSessionId] ?? []) : [];
  const renderedSessionParticipants = renderedSessionId != null ? (participants[renderedSessionId] ?? []) : [];

  const handleTakeOverControl = async () => {
    setTakingControl(true);
    try {
      await takeOverControl();
    } catch (error) {
      console.error('Failed to take over control', error);
      addToast(t('control.takeOverFailed'), 'error');
    } finally {
      setTakingControl(false);
    }
  };

  if (initStatus === 'loading') {
    return (
      <>
        <Snowfall />
        <div className="startup-loading" role="status" aria-label={t('init.loading')} aria-busy="true">
          <span className="spinner" aria-hidden="true" />
        </div>
      </>
    );
  }

  if (initStatus === 'error') {
    return (
      <>
        <div className="tav-bg" />
        <Snowfall />
        <div className="init-error" role="alertdialog" aria-modal="true" aria-labelledby="init-error-title">
          <div className="init-error-inner">
            <h1 id="init-error-title">{t('init.failed')}</h1>
            <p className="init-error-hint">{t('init.failedHint')}</p>
            <p className="init-error-detail">{initError}</p>
            {/* 焦点直接落在唯一可操作项上，键盘 / 读屏用户不必先找 */}
            <button type="button" className="init-error-retry" autoFocus onClick={() => void init()}>
              {t('init.retry')}
            </button>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="tav-bg" />
      <Snowfall />
      {startupCovering && (
        <div ref={startupOverlayRef} className="startup-loading" aria-hidden="true">
          <span className="spinner" aria-hidden="true" />
        </div>
      )}
      {readOnly && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('control.dialogLabel')}
          className="readonly-overlay"
          style={{ position: 'fixed', inset: 0, zIndex: 10000, display: 'grid', placeItems: 'center', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)' }}
        >
          <main style={{ textAlign: 'center' }}>
            <h1>{t('control.activeElsewhere')}</h1>
            <button
              type="button"
              disabled={takingControl}
              onClick={() => void handleTakeOverControl()}
              className="control-takeover-btn"
              style={{ cursor: takingControl ? 'wait' : 'pointer' }}
            >
              {t('control.takeOverHere')}
            </button>
          </main>
        </div>
      )}
      <div className={`app-shell${mobileTopbarHidden ? ' mobile-topbar-hidden' : ''}`}>
        <Sidebar onMobileOpenChange={(open) => { if (open) setMobileTopbarHidden(false); }} />
        <main className="main-area">
          <ViewSlot active={activeView === 'chat'}>
            {activeSession ? (
              <>
                <SessionHeader
                  session={activeSession}
                  participants={sessionParticipants}
                  onIdentityClick={() => setMobileTopbarHidden(false)}
                />
                <div className="chat-main-row">
                  <div className="chat-main-col">
                    {renderedSession != null && renderedSession.id === activeSession.id ? (
                      <ChatView
                        session={renderedSession}
                        messages={renderedSessionMessages}
                        participants={renderedSessionParticipants}
                        compressions={contextCompressions[renderedSession.id!] ?? []}
                        streaming={isStreamingSession}
                        active={activeView === 'chat'}
                        mobileTopbarVisible={!mobileTopbarHidden}
                        onMobileTopbarVisibilityChange={(visible) => setMobileTopbarHidden(!visible)}
                      />
                    ) : (
                      <ChatLoadingPlaceholder session={activeSession} />
                    )}
                    <ChatInput sessionId={activeSession.id!} />
                  </div>
                  <TurnQueuePanel session={activeSession} participants={sessionParticipants} />
                </div>
              </>
            ) : (
              <Dashboard />
            )}
          </ViewSlot>
          <Suspense fallback={<ViewLoading label={t('init.loading')} />}>
            {shouldMountLazyView('characters', activeView, mountedViews) && (
              <ViewSlot active={activeView === 'characters'}>
                <CharactersView active={activeView === 'characters'} />
              </ViewSlot>
            )}
            {shouldMountLazyView('settings', activeView, mountedViews) && (
              <ViewSlot active={activeView === 'settings'}>
                <SettingsView />
              </ViewSlot>
            )}
            {shouldMountLazyView('stats', activeView, mountedViews) && (
              <ViewSlot active={activeView === 'stats'}>
                <StatsView active={activeView === 'stats'} />
              </ViewSlot>
            )}
          </Suspense>
        </main>
      </div>
          <ConfirmationDialog />
          <MessageMenu />
          <Toasts />
          <AchievementModal />
          <FileDisplayModal />
          <OpeningGuide />
          <WelcomeGuide />
          <StarUnlockDialog />
          <ManualChapterTwoGuide />
          <ManualChapterThreeGuide />
          <ManualChapterFourGuide />
          {/* 游戏导出 / 导入的全局入口（会话右键菜单 / 侧边栏导入按钮共用） */}
      <GameplayEntryDialogs />
    </>
  );
}

/** 保持已访问的视图挂载，并隔离隐藏视图的焦点与辅助功能。 */
function ViewSlot({ active, children }: { active: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const lastTheme = useRef<string | undefined>();
  const revealFrame = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (active) {
      const theme = document.documentElement.dataset.theme;
      const themeChanged = lastTheme.current !== undefined && lastTheme.current !== theme;
      if (themeChanged) {
        // 隐藏视图在 content-visibility 下会延后解析变量；显示的首帧禁用过渡，
        // 避免旧主题颜色被补绘并动画到新主题。
        el.dataset.themeReveal = 'true';
        revealFrame.current = window.requestAnimationFrame(() => {
          revealFrame.current = window.requestAnimationFrame(() => {
            delete el.dataset.themeReveal;
            revealFrame.current = null;
          });
        });
      }
      lastTheme.current = theme;
      el.removeAttribute('inert');
      el.removeAttribute('aria-hidden');
      return () => {
        if (revealFrame.current != null) window.cancelAnimationFrame(revealFrame.current);
      };
    }
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && el.contains(focused)) focused.blur();
    el.setAttribute('inert', '');
    el.setAttribute('aria-hidden', 'true');
  }, [active]);
  return (
    <div ref={ref} className="view-slot" data-active={active ? 'true' : 'false'}>
      {children}
    </div>
  );
}

/** 全局注册的游戏导出/导入弹窗（供 Sidebar 与 SessionHeader 之外的入口使用） */
function GameplayEntryDialogs() {
  const [exportTarget, setExportTarget] = useState<{ sessionId: number; includeHistory: boolean } | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    const onExport = (e: CustomEvent<{ sessionId: number; includeHistory: boolean }>) => {
      setImportOpen(false);
      setExportTarget(e.detail);
    };
    const onImport = () => {
      setExportTarget(null);
      setImportOpen(true);
    };
    window.addEventListener('th-gameplay-export', onExport as EventListener);
    window.addEventListener('th-gameplay-import', onImport as EventListener);
    return () => {
      window.removeEventListener('th-gameplay-export', onExport as EventListener);
      window.removeEventListener('th-gameplay-import', onImport as EventListener);
    };
  }, []);

  return (
    <>
      {exportTarget && (
        <GameplayExportModal
          sessionId={exportTarget.sessionId}
          defaultIncludeHistory={exportTarget.includeHistory}
          onClose={() => setExportTarget(null)}
        />
      )}
      {importOpen && <GameplayImportModal onClose={() => setImportOpen(false)} />}
    </>
  );
}

function SessionHeader({
  session,
  participants,
  onIdentityClick,
}: {
  session: NonNullable<ReturnType<typeof useStore.getState>['sessions'][number]>;
  participants: ReturnType<typeof useStore.getState>['participants'][number];
  onIdentityClick?: () => void;
}) {
  const npcs = useStore((s) => s.npcs);
  const addToast = useStore((s) => s.addToast);
  const deleteSession = useStore((s) => s.deleteSession);
  const resetSessionConversation = useStore((s) => s.resetSessionConversation);
  const themeMode = useStore((s) => s.settings?.themeMode ?? 'system');
  const autoVoiceEnabled = useStore((s) => s.settings?.autoVoiceEnabled ?? false);
  const setSettings = useStore((s) => s.setSettings);
  const t = useT();
  const [showEdit, setShowEdit] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resettingSession, setResettingSession] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletingSession, setDeletingSession] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [showWorkspace, setShowWorkspace] = useState(false);
  const [showActions, setShowActions] = useState(false);
  const [visibleActionCount, setVisibleActionCount] = useState(7);
  const [isTitleTruncated, setIsTitleTruncated] = useState(false);
  const headerRef = useRef<HTMLDivElement>(null);
  const titleInfoRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);

  const messages = useStore((s) => s.messages[session.id!] ?? []);
  const contextTokens = useMemo(() => {
    const assistantMessages = messages.filter((message) => message.role === 'assistant' && message.totalTokens > 0);
    if (assistantMessages.length === 0) return null;
    if (session.mode !== 'GROUP') return assistantMessages.at(-1)!.totalTokens;
    const latestLoopIndex = assistantMessages.at(-1)!.loopIndex;
    return Math.max(...assistantMessages
      .filter((message) => message.loopIndex === latestLoopIndex)
      .map((message) => message.totalTokens));
  }, [messages, session.mode]);
  const npcRef = session.associatedId ? npcs.find((n) => n.id === session.associatedId) : null;
  const usesPublicWorkspace = session.mode === 'NPC' && npcRef?.isBuiltIn === true;
  const groupNpcs = participants.filter((p) => p.kind === 'NPC').map((p) => npcs.find((n) => n.id === p.npcId)).filter(Boolean);
  const groupMemberAvatars = (groupNpcs as NpcCharacter[]).slice(0, 4).map((n) => ({
    name: n.name,
    colorOrdinal: n.avatarColorOrdinal,
    imageUrl: n.avatarDataUrl,
  }));
  const isDarkTheme = themeMode === 'dark'
    || (themeMode === 'system' && document.documentElement.dataset.theme === 'dark');
  const toggleTheme = () => void setSettings({ themeMode: isDarkTheme ? 'light' : 'dark' });

  useLayoutEffect(() => {
    const header = headerRef.current;
    const titleInfo = titleInfoRef.current;
    const title = titleRef.current;
    if (!header || !titleInfo || !title) return;

    const updateVisibleActionCount = () => {
      setIsTitleTruncated(title.scrollWidth > title.clientWidth + 1);
      const headerStyle = getComputedStyle(header);
      const actionWidth = 34;
      const toggleWidth = 34;
      const contentWidths = Array.from(titleInfo.children).map((child) => {
        const range = document.createRange();
        range.selectNodeContents(child);
        return range.getBoundingClientRect().width;
      });
      // 窄屏沿用 260px 的标题目标宽度；宽屏标题最多可到 min(36vw, 420px)，
      // 以其实际上限为准，空间不足时同样逐步把按钮收进更多菜单。
      let titleCap = 260;
      if (!window.matchMedia('(max-width: 680px)').matches) {
        const cssTitleMaxWidth = parseFloat(getComputedStyle(title).maxWidth);
        if (Number.isFinite(cssTitleMaxWidth)) titleCap = cssTitleMaxWidth;
      }
      const desiredTitleWidth = Math.min(titleCap, Math.max(0, ...contentWidths));
      const titleOffset = titleInfo.getBoundingClientRect().left - header.getBoundingClientRect().left;
      const availableWidth = header.clientWidth
        - parseFloat(headerStyle.paddingRight)
        - titleOffset
        - desiredTitleWidth
        - 8;
      const nextCount = Math.max(0, Math.min(7, Math.floor((availableWidth - toggleWidth) / actionWidth)));
      setVisibleActionCount(nextCount);
      if (nextCount === 7) setShowActions(false);
    };

    const observer = new ResizeObserver(updateVisibleActionCount);
    observer.observe(header);
    observer.observe(titleInfo);
    observer.observe(title);
    updateVisibleActionCount();
    return () => observer.disconnect();
  }, [session.title, contextTokens]);

  useEffect(() => {
    if (!showActions) return;
    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.opening-guide-card')) return;
      if (!actionsRef.current?.contains(event.target as Node)) {
        setShowActions(false);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointerDown);
  }, [showActions]);

  useEffect(() => {
    const openMobileActions = () => setShowActions(true);
    const openEditSession = () => {
      setShowActions(false);
      setShowEdit(true);
    };
    window.addEventListener('th-manual-four-open-session-menu', openMobileActions);
    window.addEventListener('th-manual-four-edit-session', openEditSession);
    return () => {
      window.removeEventListener('th-manual-four-open-session-menu', openMobileActions);
      window.removeEventListener('th-manual-four-edit-session', openEditSession);
    };
  }, []);

  const actionStyle = {
    '--action-slot-count': visibleActionCount + (visibleActionCount < 7 ? 1 : 0),
  } as CSSProperties;

  return (
    <div ref={headerRef} className={`chat-header${session.mode === 'GROUP' ? ' chat-header-group' : ''}`} style={actionStyle}>
      <div className="chat-header-identity">
        <button className="chat-header-identity-button" type="button" onClick={onIdentityClick}>
          <SessionVisual mode={session.mode} npcName={npcRef?.name ?? undefined} hue={npcRef?.avatarColorOrdinal ?? 0} imageUrl={npcRef?.avatarDataUrl} members={session.mode === 'GROUP' ? groupMemberAvatars : undefined} size="lg" />
        </button>
        <div ref={titleInfoRef} className="tinfo">
          <button className="chat-header-title-button" type="button" onClick={onIdentityClick}>
            <span ref={titleRef} className={`ttitle${isTitleTruncated ? ' truncated' : ''}`}>{session.title}</span>
          </button>
          {contextTokens != null && (
            <div className="tsub">
              <span className="tsub-mode">{t('nav.contextUsage', { tokens: formatContextTokens(contextTokens) })}</span>
            </div>
          )}
        </div>
      </div>
      <div className={`chat-actions${showActions ? ' expanded' : ''}`} ref={actionsRef}>
        {visibleActionCount < 7 && <button
          className="btn-ghost icon-tooltip chat-actions-more"
          type="button"
          title={t('header.moreActions')}
          aria-label={t('header.moreActions')}
          aria-expanded={showActions}
          data-manual-four-target="more-actions"
          onClick={() => setShowActions(!showActions)}
        >
          <span aria-hidden="true">{showActions ? '>>' : '<<'}</span>
        </button>}
        <button className={`btn-ghost icon-tooltip chat-action-workspace${visibleActionCount < 7 ? ' action-overflow' : ''}`} title={t(usesPublicWorkspace ? 'header.workspaceRootHint' : 'header.workspaceHint')} onClick={() => setShowWorkspace(true)}>
          <Icon name="folder" size={17} />
        </button>
        <button data-manual-four-target="edit-session" className={`btn-ghost icon-tooltip chat-action-edit${visibleActionCount < 6 ? ' action-overflow' : ''}`} title={t('header.editSessionTip')} onClick={() => setShowEdit(true)}>
          <Icon name="pencil" size={17} />
        </button>
        <button className={`btn-ghost icon-tooltip chat-action-reset${visibleActionCount < 5 ? ' action-overflow' : ''}`} title={t('header.resetSessionTip')} onClick={() => setConfirmReset(true)}>
          <Icon name="refresh" size={17} />
        </button>
        <button className={`btn-ghost icon-tooltip danger chat-action-delete${visibleActionCount < 4 ? ' action-overflow' : ''}`} title={t('header.deleteTip')} onClick={() => setConfirmDelete(true)}>
          <Icon name="trash" size={17} />
        </button>
        <button className={`btn-ghost icon-tooltip chat-actions-export${visibleActionCount < 3 ? ' action-overflow' : ''}`} title={t('header.exportGameplayTip')} onClick={() => setExportOpen(true)}>
          <Icon name="share" size={17} />
        </button>
        <button
          className={`btn-ghost icon-tooltip chat-voice-toggle${autoVoiceEnabled ? ' active' : ''}${visibleActionCount < 2 ? ' action-overflow' : ''}`}
          type="button"
          title={t(autoVoiceEnabled ? 'header.disableAutoVoice' : 'header.enableAutoVoice')}
          aria-label={t(autoVoiceEnabled ? 'header.disableAutoVoice' : 'header.enableAutoVoice')}
          aria-pressed={autoVoiceEnabled}
          onClick={() => void setSettings({ autoVoiceEnabled: !autoVoiceEnabled })}
        >
          <Icon name={autoVoiceEnabled ? 'speaker' : 'speaker-off'} size={17} />
        </button>
        <button
          className={`btn-ghost icon-tooltip chat-theme-toggle${visibleActionCount < 1 ? ' action-overflow' : ''}`}
          type="button"
          title={t(isDarkTheme ? 'header.switchToLightTip' : 'header.switchToDarkTip')}
          aria-label={t(isDarkTheme ? 'header.switchToLightTip' : 'header.switchToDarkTip')}
          onClick={toggleTheme}
        >
          <Icon name={isDarkTheme ? 'sun' : 'moon'} size={17} />
        </button>
      </div>

      {showEdit && <NewSessionMenu editingSession={session} onClose={() => setShowEdit(false)} />}

      {showWorkspace && (
        <WorkspaceFileManagerModal sessionId={session.id!} onClose={() => setShowWorkspace(false)} />
      )}

      {exportOpen && (
        <GameplayExportModal
          sessionId={session.id!}
          defaultIncludeHistory={true}
          onClose={() => setExportOpen(false)}
        />
      )}

      {confirmReset && (
        <Modal onClose={() => { if (!resettingSession) setConfirmReset(false); }} size="compact">
          <div className="modal-head">
            <span className="typo-dialog-title">{t('header.resetSessionTitle')}</span>
            <button className="icon-btn" disabled={resettingSession} onClick={() => setConfirmReset(false)}><Icon name="x" /></button>
          </div>
          <div className="modal-body">
            {t('header.resetSessionConfirm', { title: session.title })}
          </div>
          <div className="modal-foot">
            <button className="btn" disabled={resettingSession} onClick={() => setConfirmReset(false)}>{t('common.cancel')}</button>
            <button
              className="btn btn-primary"
              disabled={resettingSession}
              onClick={async () => {
                if (resettingSession) return;
                setResettingSession(true);
                try {
                  await resetSessionConversation(session.id!);
                  setConfirmReset(false);
                  addToast(t('toast.sessionReset'));
                } finally {
                  setResettingSession(false);
                }
              }}
            >
              {resettingSession ? <span className="spinner spinner-on-primary" /> : <Icon name="refresh" size={13} />} {t('header.resetSessionAction')}
            </button>
          </div>
        </Modal>
      )}

      {confirmDelete && (
        <Modal onClose={() => setConfirmDelete(false)} size="compact">
          <div className="modal-head">
            <span className="typo-dialog-title">{t('header.deleteTitle')}</span>
            <button className="icon-btn" onClick={() => setConfirmDelete(false)}><Icon name="x" /></button>
          </div>
          <div className="modal-body">
            {t('header.deleteConfirm', { title: session.title })}
          </div>
          <div className="modal-foot">
            <button className="btn" onClick={() => setConfirmDelete(false)}>{t('common.cancel')}</button>
            <button
              className="btn btn-danger"
              disabled={deletingSession}
              onClick={async () => {
                if (deletingSession) return;
                setDeletingSession(true);
                try {
                  await deleteSession(session.id!);
                  setConfirmDelete(false);
                  addToast(t('toast.sessionDeleted'));
                } catch (error) {
                  addToast(t('toast.sessionDeleteFailed', { msg: (error as Error).message }), 'error');
                } finally {
                  setDeletingSession(false);
                }
              }}
            >
              <Icon name="trash" size={13} /> {t('common.delete')}
            </button>
          </div>
        </Modal>
      )}

    </div>
  );
}
