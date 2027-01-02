import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type UIEvent } from 'react';
import { Capacitor } from '@capacitor/core';
import { useStore } from '../store/store';
import { db, isTavernKeeper } from '../db/database';
import { type ChatMessage, type ChatParticipant, type ChatSession, type ContextCompression, type ToolCallRecord, displayModelName } from '../types/models';
import { Avatar, Icon, Markdown, Modal, AttachCard } from './shared';
import { FileDisplayViewButton, parseStoredDisplayRef } from './FileDisplayModal';
import { formatMetrics } from '../core/stats';
import { saveTextFile } from '../core/fileDownload';
import { availableSkillShortcuts, effectiveDisplayQueue, parseMagicCommand, speakerLabel, suggestMagicCommands, supportedMagicCommandTexts, type SkillShortcut } from '../core/turnLoop';
import { bodyBubbleMessages, groupExecutionMessages, toolCallBodyMessages } from '../core/chatExecutionGroups';
import { listInstalledSkills } from '../core/skills';
import { PERFORMANCE_GUIDANCE_PENDING_MARKER } from '../core/toolDefinitions';
import { onChatScroll, onQueueScroll, onQueueScrollIntent, registerChatEl, registerQueueEl, scrollChatTo, scrollQueueToLoop } from '../core/linkedScroll';
import { useT, translate } from '../core/i18n';
import { escapeRegExp, prettyJson, trimEdgeNewlines } from '../core/strings';
import { copyText } from '../core/clipboard';
import { clearTextSelection, shouldSuppressContextMenuWhileTyping, useTouchLongPress } from '../core/longPress';
import { fixedViewportPoint } from '../core/viewport';
import { keepStickyBottom, isNearBottom } from '../core/stickyBottom';
import { PopoverMenu } from './PopoverMenu';
import { requestStarUnlock } from './StarUnlockDialog';
import { useGithubStarUnlock, isGithubStarUnlocked } from '../core/githubStar';
import { shouldSuppressImeEnter } from '../core/ime';

const CharacterBookEditor = lazy(() => import('./CharacterBookEditor'));
/** 当前轮次没有发言记录时共用的空列表，避免每次渲染生成新数组。 */
const NO_SPEAKERS: string[] = [];

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function displayUserPersonaPlaceholder(content: string, userPersonaName: string | null): string {
  return userPersonaName ? content.replace(/\{\{\s*user\s*\}\}/gi, userPersonaName) : content;
}

function renderComposerRichNodes(
  text: string,
  names: string[],
  mode?: ChatSession['mode'],
  nsfwEnabled = true,
  skillShortcuts: readonly SkillShortcut[] = [],
): ReactNode[] {
  if (!text) return [];
  const mentionRe =
    names.length > 0
      ? new RegExp(`@(?:${[...names].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})(?=\\s|[，。！？,.!?]|$)`, 'g')
      : null;
  const hits: Array<{ start: number; end: number; cls: string }> = [];
  if (mentionRe) {
    for (const m of text.matchAll(mentionRe)) {
      hits.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, cls: 'mention mention-live' });
    }
  }
  // 行首魔法指令及其前缀也用高亮颜色
  const cmdMatch = /^(\/[^\s]*)/.exec(text);
  const cmdTok = cmdMatch ? cmdMatch[1] : '';
  if (cmdTok && suggestMagicCommands(cmdTok, mode, nsfwEnabled, skillShortcuts).length > 0) {
    hits.push({ start: 0, end: cmdTok.length, cls: 'cmd-live' });
  }
  if (hits.length === 0) return [];
  hits.sort((a, b) => a.start - b.start);
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const h of hits) {
    if (h.start < last) continue;
    if (h.start > last) out.push(text.slice(last, h.start));
    out.push(<span key={`h-${i++}`} className={h.cls}>{text.slice(h.start, h.end)}</span>);
    last = h.end;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** 从 dataUrl / URL 猜测一个可显示的文件名 */
function attachmentName(a: string): string {
  const attach = translate('common.attachment');
  if (a.startsWith('data:')) {
    const m = /^data:([^;]+);/.exec(a);
    const mime = m ? m[1] : '';
    const ext = mime.split('/')[1] || 'bin';
    return `${attach}.${ext}`;
  }
  try {
    const u = new URL(a);
    const name = u.pathname.split('/').pop();
    if (name) return decodeURIComponent(name);
  } catch {
    /* ignore */
  }
  return attach;
}

// ============================================================
// 聊天内容区
// ============================================================

export function ChatView({
  session,
  messages,
  participants,
  compressions,
  streaming,
  active = true,
  mobileTopbarVisible = true,
  onMobileTopbarVisibilityChange,
}: {
  session: ChatSession;
  messages: ChatMessage[];
  participants: ChatParticipant[];
  compressions: ContextCompression[];
  streaming: boolean;
  /** 是否为当前显示的 Tab。切走的 Tab 不显示（display:none 或 content-visibility:hidden）。 */
  active?: boolean;
  mobileTopbarVisible?: boolean;
  onMobileTopbarVisibilityChange?: (visible: boolean) => void;
}) {
  // 当前正在流式生成的 assistant 草稿；其余消息都视为已生成完毕。
  const streamingMessageId = streaming && messages.length > 0
    && messages[messages.length - 1].role === 'assistant'
    ? messages[messages.length - 1].id
    : undefined;
  const scrollRef = useRef<HTMLDivElement>(null);
  const chatColumnRef = useRef<HTMLDivElement>(null);
  const streamingScrollFrameRef = useRef<number | null>(null);
  const streamingScrollTargetRef = useRef(0);
  const streamingProgrammaticScrollTopRef = useRef<number | null>(null);
  const followStreamingRef = useRef(true);
  const suspendStickyScrollRef = useRef(false);
  const positionedSessionRef = useRef<{ id: number | undefined; messageCount: number } | null>(null);
  const scrollMemory = useRef<{ sessionId: number | undefined; top: number; atBottom: boolean }>({
    sessionId: undefined,
    top: 0,
    atBottom: true,
  });
  const mobileTopbarScrollTopRef = useRef(0);
  const mobileTopbarScrollDeltaRef = useRef(0);
  const mobileTopbarVisibleRef = useRef(true);
  const mobileTopbarTransitionUntilRef = useRef(0);
  const mobileScrollIntentUntilRef = useRef(0);
  const linkedScrollFrameRef = useRef<number | null>(null);
  const linkedScrollTimerRef = useRef<number | null>(null);
  const updateStreaming = useStore((s) => s.streaming.sessionId === session.id);
  const [skillCommands, setSkillCommands] = useState<string[]>([]);

  useEffect(() => {
    mobileTopbarVisibleRef.current = mobileTopbarVisible;
    mobileTopbarScrollDeltaRef.current = 0;
  }, [mobileTopbarVisible]);
  const t = useT();
  const compressionsByEndMessageId = useMemo(
    () => new Map(compressions.map((compression) => [compression.endMessageId, compression])),
    [compressions],
  );
  const parsedToolCallsCache = useRef(new Map<number, { source: string; calls: ToolCallRecord[] }>());
  const toolMessageData = useMemo(() => {
    const resultsByCallId = new Map<string, ChatMessage[]>();
    const displayedCallIds = new Set<string>();
    const callsByMessageId = new Map<number, ToolCallRecord[]>();

    for (const message of messages) {
      if (message.role === 'tool' && message.toolCallId) {
        const results = resultsByCallId.get(message.toolCallId);
        if (results) results.push(message);
        else resultsByCallId.set(message.toolCallId, [message]);
        continue;
      }
      if (message.role !== 'assistant' || !message.toolCallsJson) continue;

      const cached = message.id != null ? parsedToolCallsCache.current.get(message.id) : undefined;
      let calls: ToolCallRecord[];
      if (cached?.source === message.toolCallsJson) {
        calls = cached.calls;
      } else {
        try {
          calls = JSON.parse(message.toolCallsJson) as ToolCallRecord[];
        } catch {
          calls = [];
        }
        if (message.id != null) {
          parsedToolCallsCache.current.set(message.id, { source: message.toolCallsJson, calls });
        }
      }
      if (message.id != null) callsByMessageId.set(message.id, calls);
      for (const call of calls) if (call.id) displayedCallIds.add(call.id);
    }

    return { resultsByCallId, displayedCallIds, callsByMessageId };
  }, [messages]);
  const executionMessageData = useMemo(
    () => groupExecutionMessages(messages, toolMessageData.callsByMessageId),
    [messages, toolMessageData.callsByMessageId],
  );

  useEffect(() => {
    const el = scrollRef.current;
    // 注册滚动容器，供「对话⇄队列」双向联动（registerChatEl 内部会重置抑制标志）
    registerChatEl(el);
    return () => registerChatEl(null); // 卸载时解除引用，避免跨会话联动到已卸载的容器
  }, []);

  useLayoutEffect(() => {
    if (!active) return;
    mobileTopbarVisibleRef.current = true;
    mobileTopbarScrollDeltaRef.current = 0;
    mobileTopbarTransitionUntilRef.current = 0;
    onMobileTopbarVisibilityChange?.(true);
    const el = scrollRef.current;
    if (el) mobileTopbarScrollTopRef.current = el.scrollTop;
    // 回调只负责同步外层壳状态；切换会话时才需要重置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, session.id]);

  // 进入或切换会话时直接定位到最新消息，不播放滚动动画。
  useLayoutEffect(() => {
    if (!active) return;
    const el = scrollRef.current;
    if (!el) return;
    const positioned = positionedSessionRef.current;
    const enteringSession = positioned?.id !== session.id;
    const historyJustLoaded = positioned != null && positioned.id === session.id && positioned.messageCount === 0 && messages.length > 0;
    if (!enteringSession && !historyJustLoaded) return;
    el.scrollTop = el.scrollHeight;
    positionedSessionRef.current = { id: session.id, messageCount: messages.length };
  }, [active, session.id, messages.length]);

  useLayoutEffect(() => {
    if (!active) return;
    const el = scrollRef.current;
    if (!el) return;
    const memory = scrollMemory.current;
    // 记下的位置属于另一个会话（切 Tab 的同时也切换了会话）：直接贴底。
    if (memory.sessionId !== session.id) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    el.scrollTop = memory.atBottom ? el.scrollHeight : memory.top;
  }, [active, session.id]);

  // 自动滚动到底（新消息 / 流式更新时）：群聊流式生成时同样跟随最新内容。
  // 将 token 的高频更新合并至一个 requestAnimationFrame，并插值追赶最新底部位置。
  // 不反复重启浏览器的 smooth 动画，滚动可以保持连续。
  const isGroup = session.mode === 'GROUP';
  useEffect(() => () => {
    if (streamingScrollFrameRef.current != null) cancelAnimationFrame(streamingScrollFrameRef.current);
    if (linkedScrollFrameRef.current != null) cancelAnimationFrame(linkedScrollFrameRef.current);
    if (linkedScrollTimerRef.current != null) window.clearTimeout(linkedScrollTimerRef.current);
    if (chatColumnRef.current) chatColumnRef.current.style.paddingBottom = '';
  }, []);
  useLayoutEffect(() => {
    if (updateStreaming) return;
    if (streamingScrollFrameRef.current != null) cancelAnimationFrame(streamingScrollFrameRef.current);
    streamingScrollFrameRef.current = null;
    if (chatColumnRef.current) chatColumnRef.current.style.paddingBottom = '';
  }, [updateStreaming]);
  useLayoutEffect(() => {
    if (!active) return;
    const el = scrollRef.current;
    if (!el) return;
    if (positionedSessionRef.current?.id !== session.id) return;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed) return;
    const nearBottom = isNearBottom(el.scrollHeight, el.scrollTop, el.clientHeight);
    if (!updateStreaming) followStreamingRef.current = true;
    if (updateStreaming && !followStreamingRef.current) return;
    // 群聊：仅在已处于底部或正在流式生成时自动吸附（流式画布增长时继续跟随），
    // 用户主动向上回看时不打断。
    if (!isGroup || nearBottom || updateStreaming) {
      if (!updateStreaming) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        return;
      }
      streamingScrollTargetRef.current = el.scrollHeight;
      if (streamingScrollFrameRef.current != null) return;
      const followStreamingBottom = () => {
        const container = scrollRef.current;
        if (!container || !followStreamingRef.current) {
          streamingScrollFrameRef.current = null;
          return;
        }
        // iOS 等浏览器的键盘只会压缩 visualViewport，聊天容器的 clientHeight
        // 仍可能包含被键盘覆盖的区域。以可见视口底部作为滚动终点，确保思考卡片
        // 完整露在输入框和键盘上方。
        streamingScrollTargetRef.current = Math.max(streamingScrollTargetRef.current, container.scrollHeight);
        const viewport = window.visualViewport;
        const containerTop = container.getBoundingClientRect().top;
        const visibleHeight = Math.min(
          container.clientHeight,
          Math.max(0, (viewport?.height ?? window.innerHeight) - containerTop),
        );
        const keyboardCoveredHeight = Math.max(0, container.clientHeight - visibleHeight);
        // 为视觉视口被键盘遮住的部分追加底部空间。这样浏览器的原生滚动上限
        // 也能让思考气泡越过输入框，而不是把目标位置夹回旧的底部。
        const column = chatColumnRef.current;
        if (column) column.style.paddingBottom = `${keyboardCoveredHeight + 8}px`;
        const target = Math.min(
          Math.max(0, container.scrollHeight - container.clientHeight),
          Math.max(0, streamingScrollTargetRef.current - visibleHeight + 8),
        );
        const distance = target - container.scrollTop;
        if (Math.abs(distance) < 0.5) {
          streamingProgrammaticScrollTopRef.current = target;
          container.scrollTop = target;
          streamingScrollFrameRef.current = requestAnimationFrame(followStreamingBottom);
          return;
        }
        // 思考内容增长时加快追赶速度，避免平滑动画长期落后于卡片底部。
        const step = Math.sign(distance) * Math.max(2, Math.abs(distance) * 0.45);
        const nextTop = container.scrollTop + (Math.abs(step) >= Math.abs(distance) ? distance : step);
        streamingProgrammaticScrollTopRef.current = nextTop;
        container.scrollTop = nextTop;
        streamingScrollFrameRef.current = requestAnimationFrame(followStreamingBottom);
      };
      streamingScrollFrameRef.current = requestAnimationFrame(followStreamingBottom);
    }
    // 恢复由上方 layout effect 处理。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length, updateStreaming, messages[messages.length - 1]?.content.length, isGroup]);

  // 软键盘弹起 / 收起等容器高度变化时，在绘制前同步贴底（实现见 core/stickyBottom.ts）。
  // 输入内容导致的输入框高度变化由下方事件临时挂起，不改变阅读位置。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    return keepStickyBottom(el, undefined, () => suspendStickyScrollRef.current);
  }, []);

  // 任意通用弹窗内的编辑控件都会触发软键盘；后台聊天列表在此期间保持位置。
  // 焦点进入时立即冻结，失焦并等待键盘收起动画结束后再恢复。
  useEffect(() => {
    let resumeTimer = 0;
    const isModalEditor = (target: EventTarget | null) =>
      target instanceof HTMLElement
      && target.matches('input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]')
      && target.closest('.modal-root') != null;
    const onFocusIn = (event: FocusEvent) => {
      if (!isModalEditor(event.target)) return;
      window.clearTimeout(resumeTimer);
      suspendStickyScrollRef.current = true;
    };
    const onFocusOut = (event: FocusEvent) => {
      if (!isModalEditor(event.target)) return;
      window.clearTimeout(resumeTimer);
      resumeTimer = window.setTimeout(() => {
        suspendStickyScrollRef.current = false;
      }, 350);
    };
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    return () => {
      window.clearTimeout(resumeTimer);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
    };
  }, []);

  const npcId = session.associatedId;
  const npc = useStore((s) => s.npcs.find((n) => n.id === npcId));
  const userPersonaName = useStore((s) => {
    const personaId = session.userPersonaNpcId;
    return personaId != null ? s.npcs.find((npc) => npc.id === personaId)?.name ?? null : null;
  });
  const chatNpc = useStore((s) => session.associatedId != null ? s.npcs.find((candidate) => candidate.id === session.associatedId) : undefined);
  const tavernKeeper = session.mode === 'NPC' && chatNpc != null && isTavernKeeper(chatNpc);

  useEffect(() => {
    if (!tavernKeeper) {
      setSkillCommands([]);
      return;
    }
    let active = true;
    listInstalledSkills()
      .then((skills) => {
        if (active) setSkillCommands(availableSkillShortcuts(skills).map((shortcut) => shortcut.command));
      })
      .catch(() => { if (active) setSkillCommands([]); });
    return () => { active = false; };
  }, [tavernKeeper, messages.length]);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    // 隐藏过程中浏览器会把滚动位置夹到 0 并派发一次 scroll 事件，
    // 那不是用户的滚动意图，不能覆盖掉记下的位置。
    if (!active || el.clientHeight === 0) return;
    const atBottom = isNearBottom(el.scrollHeight, el.scrollTop, el.clientHeight);
    if (updateStreaming && followStreamingRef.current) {
      const programmaticTop = streamingProgrammaticScrollTopRef.current;
      // 仅忽略刚刚由自动跟随写入的位置；其它滚动事件都来自用户，应立刻停止跟随。
      if (programmaticTop != null && Math.abs(el.scrollTop - programmaticTop) <= 2) {
        streamingProgrammaticScrollTopRef.current = null;
      }
    }
    scrollMemory.current = {
      sessionId: session.id,
      top: el.scrollTop,
      atBottom,
    };

    if (window.matchMedia('(max-width: 680px)').matches) {
      const now = performance.now();
      const previousTop = mobileTopbarScrollTopRef.current;
      const delta = el.scrollTop - previousTop;
      mobileTopbarScrollTopRef.current = el.scrollTop;
      const hasRecentUserIntent = now < mobileScrollIntentUntilRef.current;

      // 顶栏显隐会改变滚动容器高度，并因此产生一小段反向 scroll；过渡期间只同步基准，
      // 不把这段布局反馈当成新的手势方向，避免缓慢拖动时反复显隐。
      if (now >= mobileTopbarTransitionUntilRef.current && hasRecentUserIntent) {
        const accumulated = mobileTopbarScrollDeltaRef.current;
        mobileTopbarScrollDeltaRef.current = delta === 0 || Math.sign(delta) === Math.sign(accumulated)
          ? accumulated + delta
          : delta;
      }

      const accumulated = mobileTopbarScrollDeltaRef.current;
      const shouldShow = el.scrollTop <= 56;
      const shouldHide = hasRecentUserIntent && el.scrollTop > 72 && accumulated >= 18;
      if (now >= mobileTopbarTransitionUntilRef.current
        && ((shouldShow && !mobileTopbarVisibleRef.current) || (shouldHide && mobileTopbarVisibleRef.current))) {
        mobileTopbarVisibleRef.current = shouldShow;
        mobileTopbarScrollDeltaRef.current = 0;
        mobileTopbarTransitionUntilRef.current = now + 260;
        onMobileTopbarVisibilityChange?.(shouldShow);
      }
    }

    const scheduleLinkedScroll = () => {
      if (linkedScrollFrameRef.current != null) return;
      linkedScrollFrameRef.current = requestAnimationFrame(() => {
        linkedScrollFrameRef.current = null;
        onChatScroll();
      });
    };
    const transitionDelay = mobileTopbarTransitionUntilRef.current - performance.now();
    if (transitionDelay <= 0) {
      scheduleLinkedScroll();
    } else if (linkedScrollTimerRef.current == null) {
      linkedScrollTimerRef.current = window.setTimeout(() => {
        linkedScrollTimerRef.current = null;
        scheduleLinkedScroll();
      }, transitionDelay);
    }
  };

  return (
    <div
      className="chat-scroll"
      ref={scrollRef}
      onScroll={handleScroll}
      onWheel={() => {
        mobileScrollIntentUntilRef.current = performance.now() + 250;
        if (updateStreaming) followStreamingRef.current = false;
      }}
      onTouchStart={() => {
        mobileScrollIntentUntilRef.current = performance.now() + 1_000;
        if (updateStreaming) followStreamingRef.current = false;
      }}
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse') mobileScrollIntentUntilRef.current = performance.now() + 250;
        if (updateStreaming && event.pointerType === 'mouse') followStreamingRef.current = false;
      }}
    >
      <div className="chat-col" ref={chatColumnRef}>
        {messages.length === 0 && (
          <div className="empty-state fade-up">
            <div className="big">🫖</div>
            <div>
              {session.mode === 'STANDARD' && <><b>{t('chat.emptyStandardTitle')}</b><br />{t('chat.emptyStandardSub')}</>}
              {session.mode === 'NPC' && <><b>{t('chat.emptyNpcTitle', { name: npc?.name ?? t('chat.speakerChar') })}</b><br />{npc?.greeting}</>}
              {session.mode === 'GROUP' && <><b>{t('chat.emptyGroupTitle')}</b><br />{t('chat.emptyGroupSub')}</>}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <Fragment key={m.id}>
            {!executionMessageData.mergedMessageIds.has(m.id!) && (
              <MessageBubble
                msg={m}
                session={session}
                participants={participants}
                userPersonaName={userPersonaName}
                loopIndex={isGroup ? (m.loopIndex ?? 0) : null}
                streaming={streaming && (
                  m.id === lastMsgId(messages)
                  || (m.id != null && executionMessageData.groupsByAnchorId.get(m.id)?.some((message) => message.id === lastMsgId(messages)) === true)
                )}
                streamingMessageId={streamingMessageId}
                toolResultsByCallId={toolMessageData.resultsByCallId}
                suppressedResultIds={toolMessageData.displayedCallIds}
                executionMessages={m.id == null ? undefined : executionMessageData.groupsByAnchorId.get(m.id)}
                callsByMessageId={toolMessageData.callsByMessageId}
                skillCommands={skillCommands}
              />
            )}
            {compressionsByEndMessageId.has(m.id!) && (
              <div className="compression-banner-wrap">
                <div
                  className="sys-banner fade-up compression-banner"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    // 软键盘弹出期间不响应触摸长按，避免菜单打断输入；
                    // 触摸可能先让输入框失焦并收起键盘，还要看手势开始时的状态。
                    // 鼠标右键不受影响。
                    if (shouldSuppressContextMenuWhileTyping(e.nativeEvent)) return;
                    const compression = compressionsByEndMessageId.get(m.id!);
                    if (compression) openCompressionMenu(e, compression.summary, compression, t('chat.contextCompressed'));
                  }}
                >
                  ⟐ {t('chat.contextCompressed')}
                </div>
              </div>
            )}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function lastMsgId(messages: ChatMessage[]): number | undefined {
  return messages.length > 0 ? messages[messages.length - 1].id : undefined;
}

// ============================================================
// 单条消息气泡
// ============================================================

/** 消息气泡共用的长按 / 右键菜单手势。 */
function useMessageLongPress(msg: ChatMessage, session: ChatSession) {
  return useTouchLongPress(
    (point) => openMsgMenuAt(point, msg, session),
    (event) => openMsgMenu(event, msg, session),
  );
}

function MessageActionRow({ msg, session }: { msg: ChatMessage; session: ChatSession }) {
  const actions = useMessageActions(msg, session);
  const hasMetrics = msg.latencyMs != null || msg.promptTokens > 0 || msg.completionTokens > 0;

  return (
    <div className="message-actions" role="toolbar">
      {hasMetrics && (
        <>
          <span className="message-action-metrics message-action-metrics-wide">{formatMetrics(msg)}</span>
          <span className="message-action-metrics message-action-metrics-narrow">{formatMetrics(msg, false)}</span>
        </>
      )}
      {actions.map((action) => (
        <button
          key={action.label}
          className="message-action-btn"
          type="button"
          title={action.label}
          aria-label={action.label}
          onClick={(event) => {
            event.stopPropagation();
            void action.onClick();
          }}
        >
          <Icon name={action.icon} size={13} />
        </button>
      ))}
    </div>
  );
}

function MessageBubble({
  msg,
  session,
  participants,
  userPersonaName,
  streaming,
  streamingMessageId,
  loopIndex,
  toolResultsByCallId,
  suppressedResultIds,
  executionMessages,
  callsByMessageId,
  skillCommands,
}: {
  msg: ChatMessage;
  session: ChatSession;
  participants: ChatParticipant[];
  userPersonaName: string | null;
  streaming: boolean;
  /** 当前正在流式生成的 assistant 消息 id。 */
  streamingMessageId?: number;
  /** 群聊循环号（0 起）；非群聊为 null */
  loopIndex: number | null;
  /** 工具结果按 toolCallId 分组（用于并入发起它的调用卡片内部展示） */
  toolResultsByCallId: Map<string, ChatMessage[]>;
  /** 已在 assistant 消息工具卡片内展示结果的 toolCallId 集合（独立结果行不再重复渲染） */
  suppressedResultIds: Set<string>;
  /** 归并到当前正文消息的连续执行消息，最后一项为当前消息。 */
  executionMessages?: ChatMessage[];
  callsByMessageId: Map<number, ToolCallRecord[]>;
  skillCommands: string[];
}) {
  const t = useT();
  const turnStreaming = useStore((s) => s.streaming.sessionId === session.id);
  const npcs = useStore((s) => s.npcs);
  const executionGroup = executionMessages ?? [msg];
  const contentMessage = executionGroup[executionGroup.length - 1];
  const longPressProps = useMessageLongPress(contentMessage, session);
  // System 消息（/new 标记）
  if (msg.role === 'system') {
    const content = msg.content === '开始新话题'
      ? t('chat.newTopicMarker')
      : msg.content === PERFORMANCE_GUIDANCE_PENDING_MARKER
        ? t('chat.nsfwPendingMarker')
        : msg.content;
    return (
      <div className="sys-banner fade-up" data-loop={loopIndex ?? undefined}>⟐ {content}</div>
    );
  }

  // 工具消息
  if (msg.role === 'tool') {
    // 该结果已并入发起它的工具调用卡片内部 → 不再独立渲染
    if (msg.toolCallId && suppressedResultIds.has(msg.toolCallId)) return null;
    const isError = msg.content.startsWith('ERROR:') || msg.content.startsWith('CANCELLED:');
    // 展示类工具：结果里带有 DISPLAY_REF 前缀，收起前缀展示干净的摘要
    const displayPayload = msg.displayRef ? parseStoredDisplayRef(msg.displayRef) : null;
    const displayContent = displayPayload
      ? (msg.content.replace(/^DISPLAY_REF: [^\n]*\n?/, '') || t('display.view'))
      : msg.content;
    return (
      <div className="msg-row tool-row fade-up" data-loop={loopIndex ?? undefined} data-speaker={msg.speakerParticipantId != null ? String(msg.speakerParticipantId) : undefined}>
        <div className="msg-body">
          <div className={`tool-result ${isError ? 'err' : ''}`}>
            <Icon name={isError ? 'cancel' : 'check'} size={13} />
            <span className="mono">{displayContent.slice(0, 200)}{displayContent.length > 200 ? '…' : ''}</span>
          </div>
          {/* 展示类工具（file_display）：保留「查看」按钮，随时重开已展示的文件 */}
          {msg.displayRef && <FileDisplayViewButton displayRef={msg.displayRef} />}
        </div>
      </div>
    );
  }

  const toolCalls = (() => {
    try {
      return JSON.parse(msg.toolCallsJson || '[]') as ToolCallRecord[];
    } catch {
      return [];
    }
  })();

  const isUser = msg.role === 'user';
  const speaker = msg.speakerParticipantId != null
    ? participants.find((p) => p.participantId === msg.speakerParticipantId)
    : undefined;
  const speakerName = msg.speakerName ?? (isUser ? t('common.user') : session.mode === 'NPC' ? t('chat.speakerChar') : t('chat.speakerAssistant'));
  const speakerNpc = speaker?.npcId ? npcs.find((npc) => npc.id === speaker.npcId) : undefined;
  const npcHue = speakerNpc?.avatarColorOrdinal ?? 0;
  const npcAvatar = speakerNpc?.avatarDataUrl ?? null;

  // 每个带正文或附件的执行消息都有独立气泡，但仍共享当前这一条头像分组。
  // 带工具调用的正文还会同时出现在执行轨迹中，不再需要折叠/淡出动画。
  const bodyBubbles = bodyBubbleMessages(executionGroup).map((message) => {
    const content = trimEdgeNewlines(message.content);
    const attachments = message.attachments.map((src, index) => ({
      src,
      name: message.attachmentInfos?.[index]?.displayName || attachmentName(src),
    }));
    let text = '';
    if (content) {
      const visible = session.mode === 'GROUP'
        ? content.replace(/@(?:用户|用戶)(?=\s|[，。！？,.!?]|$)/g, '@User')
        : content;
      text = displayUserPersonaPlaceholder(
        message.displayHandoffMention ? `${visible}${visible ? ' ' : ''}@User` : visible,
        userPersonaName,
      );
    }
    return {
      message,
      text,
      attachments,
    };
  });
  const lastMessageHasBody =
    trimEdgeNewlines(contentMessage.content).length > 0 || contentMessage.attachments.length > 0;

  if (isUser) {
    return <UserBubble msg={msg} session={session} userPersonaName={userPersonaName} loopIndex={loopIndex} skillCommands={skillCommands} />;
  }

  // 用于「点击队列发言 → 对话定位」：NPC 用 participantId，玩家/未知用 null（定位到循环首条）
  const speakerKey = msg.speakerParticipantId != null ? String(msg.speakerParticipantId) : null;

  // 群聊：NPC 发言的 @台词 高亮（斜体加粗 + 特殊颜色）
  const mentionNames = session.mode === 'GROUP'
    ? participants
      .filter((p) => p.participantId !== msg.speakerParticipantId)
      .map((p) => p.kind === 'PLAYER' ? 'User' : p.displayName)
    : [];

  return (
    <div
      className={`msg-row npc-row fade-up ${streaming ? 'streaming' : ''}`}
      data-loop={loopIndex ?? undefined}
      data-speaker={speakerKey ?? undefined}
      {...longPressProps}
    >
      <Avatar name={speakerName} colorOrdinal={npcHue} imageUrl={npcAvatar} />
      <div className="msg-body">
        <div className="msg-head">
          <span className="msg-name">{speakerName}</span>
          <span className="msg-time">{fmtTime(contentMessage.timestamp)}</span>
        </div>
        {(executionMessages?.some((message) =>
          Boolean(message.thinkingContent) || (message.id != null && (callsByMessageId.get(message.id) ?? []).length > 0)
        ) || msg.thinkingContent || toolCalls.length > 0) && (
          <ExecutionTrace
            messages={executionMessages ?? [msg]}
            session={session}
            callsByMessageId={callsByMessageId}
            toolResultsByCallId={toolResultsByCallId}
            mentionNames={mentionNames}
            live={streaming && !lastMessageHasBody}
            turnStreaming={turnStreaming}
          />
        )}
        {bodyBubbles.map((bubble, index) => {
          // 只隐藏当前仍在生成的这条气泡的底栏；已完成的气泡不再因后续工具步骤重新进入生成态。
          const bubbleStreaming = bubble.message.id != null
            && bubble.message.id === streamingMessageId
            && bubble.message.latencyMs == null;
          return (
            <div
              key={bubble.message.id ?? `bubble-${index}`}
              className={`bubble ${isUser ? 'bubble-user' : ''}`}
            >
              {bubble.attachments.length > 0 && (
                <div className="attachments">
                  {bubble.attachments.map((attachment, i) => (
                    <AttachCard key={i} src={attachment.src} name={attachment.name} thumbnail />
                  ))}
                </div>
              )}
              {(bubble.text || bubbleStreaming) && (
                <div className="bubble-text">
                  {bubble.text ? <Markdown text={bubble.text} mentionNames={mentionNames} /> : <span className="stream-cursor" />}
                </div>
              )}
              {!bubbleStreaming && (
                <MessageActionRow msg={bubble.message} session={session} />
              )}
            </div>
          );
        })}
        {contentMessage.interrupted && !streaming && (
          <div className="msg-metrics">{t('chat.interrupted')}</div>
        )}
      </div>
    </div>
  );
}

function ForkMessageModal({ msg, session, onDone }: { msg: ChatMessage; session: ChatSession; onDone: () => void }) {
  const t = useT();
  const forkSession = useStore((s) => s.forkSession);
  const [title, setTitle] = useState(`${session.title} #fork`);
  const [saving, setSaving] = useState(false);
  const trimmedTitle = title.trim();

  const confirmFork = async () => {
    if (!trimmedTitle || saving) return;
    setSaving(true);
    try {
      const newSessionId = await forkSession(msg.id!, trimmedTitle);
      if (newSessionId != null) onDone();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={() => { if (!saving) onDone(); }} size="compact">
      <div className="modal-head">
        <span className="typo-dialog-title">{t('chat.forkTitle')}</span>
        <button className="icon-btn" disabled={saving} onClick={onDone} aria-label={t('common.close')}><Icon name="x" /></button>
      </div>
      <div className="modal-body">
        <p className="fork-message-description">{t('chat.forkConfirm')}</p>
        <div className="field">
          <label htmlFor={`fork-message-title-${msg.id}`}>{t('chat.forkName')}</label>
          <input
            id={`fork-message-title-${msg.id}`}
            className="input"
            value={title}
            maxLength={60}
            autoFocus
            disabled={saving}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void confirmFork();
              }
            }}
          />
        </div>
      </div>
      <div className="modal-foot">
        <button className="btn" disabled={saving} onClick={onDone}>{t('common.cancel')}</button>
        <button className="btn btn-primary" disabled={!trimmedTitle || saving} onClick={() => void confirmFork()}>{t('chat.forkConfirmAction')}</button>
      </div>
    </Modal>
  );
}

/** 统一消息编辑弹窗，集中处理虚拟键盘、滚动与安全区适配。 */
function MessageEditorModal({
  msg,
  session,
  onDone,
}: {
  msg: ChatMessage;
  session: ChatSession;
  onDone: () => void;
}) {
  const t = useT();
  const [text, setText] = useState(msg.content);
  const [attachments, setAttachments] = useState<{ dataUrl: string; name: string }[]>(
    msg.attachments.map((a, i) => ({ dataUrl: a, name: msg.attachmentInfos?.[i]?.displayName || attachmentName(a) }))
  );
  const fileRef = useRef<HTMLInputElement>(null);
  const editMessage = useStore((s) => s.editMessage);
  const saveMessageOnly = useStore((s) => s.saveMessageOnly);
  const streaming = useStore((s) => s.streaming.sessionId === session.id);
  // 玩家（user）消息：保存并重新生成；NPC（assistant）消息：仅保存、不触发生成
  const isUserMsg = msg.role === 'user';

  const doSave = async () => {
    if (!text.trim() || streaming) return;
    // 立即退回消息气泡状态；保存 + 重新生成在后台继续
    onDone();
    await editMessage(
      msg.id!,
      text,
      session.id!,
      attachments.map((a) => a.dataUrl),
      attachments.map((a) => a.name)
    );
  };

  const doSaveOnly = async () => {
    if (!text.trim() || streaming) return;
    onDone();
    await saveMessageOnly(
      msg.id!,
      text,
      session.id!,
      attachments.map((a) => a.dataUrl),
      attachments.map((a) => a.name)
    );
  };

  // 主按钮动作：玩家 → 保存并重新生成；NPC → 仅保存
  const primaryAction = isUserMsg ? doSave : doSaveOnly;

  return (
    <Modal onClose={onDone} size="wide" className="message-editor-modal">
      <div className="modal-head">
        <span>{t('chat.editMsg')}</span>
        <button className="icon-btn" onClick={onDone} aria-label={t('common.close')}>×</button>
      </div>
      <div className="modal-body message-editor-body">
        <textarea
          className="textarea message-editor-textarea"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void primaryAction();
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              onDone();
            }
          }}
        />
        {attachments.length > 0 && (
          <div className="attachments message-editor-attachments">
            {attachments.map((a, i) => (
              <AttachCard
                key={i}
                src={a.dataUrl}
                name={a.name}
                compact
                onRemove={() => setAttachments(attachments.filter((_, j) => j !== i))}
              />
            ))}
          </div>
        )}
      </div>
      <div className="modal-foot message-editor-actions">
        <input
          ref={fileRef}
          id={`message-editor-attachment-${msg.id}`}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            const files = e.target.files;
            if (files) {
              Array.from(files).forEach((f) => readFileAsDataUrl(f).then((url) => setAttachments((prev) => [...prev, { dataUrl: url, name: f.name }])));
            }
            e.target.value = '';
          }}
        />
        <label className="btn btn-sm message-editor-attachment" htmlFor={`message-editor-attachment-${msg.id}`}>
          <Icon name="image" size={12} /> {t('chat.addAttachment')}
        </label>
        <span className="message-editor-hint">{t('chat.saveHint')}</span>
        <button className="btn btn-sm" onClick={onDone}>{t('common.cancel')}</button>
        <button className="btn btn-sm btn-primary" disabled={!text.trim() || streaming} onClick={() => void primaryAction()}>
          {isUserMsg ? t('chat.saveRegenerate') : t('chat.saveOnly')}
        </button>
      </div>
    </Modal>
  );
}

function UserBubble({ msg, session, userPersonaName, loopIndex, skillCommands }: { msg: ChatMessage; session: ChatSession; userPersonaName: string | null; loopIndex?: number | null; skillCommands: string[] }) {
  const t = useT();
  const participants = useStore((s) => (session.id != null ? (s.participants[session.id] ?? []) : []));
  const longPressProps = useMessageLongPress(msg, session);
  // 群聊中「用户消息」的 @角色名 也作为特殊指令高亮（点名）
  const mentionNames =
    session.mode === 'GROUP'
      ? participants.filter((p) => p.kind === 'NPC').map((p) => p.displayName)
      : [];
  return (
    <div
      className="msg-row user-row fade-up"
      data-loop={loopIndex ?? undefined}
      data-speaker="player"
      {...longPressProps}
    >
      <div className="avatar sm user-avatar">{t('common.me')}</div>
      <div className="msg-body">
        <div className="msg-head right">
          <span className="msg-time">{fmtTime(msg.timestamp)}</span>
          <span className="msg-name">{t('common.you')}</span>
        </div>
        <div className="bubble bubble-user">
          {msg.attachments.length > 0 && (
            <div className="attachments">
              {msg.attachments.map((a, i) => (
                <AttachCard key={i} src={a} name={msg.attachmentInfos?.[i]?.displayName || attachmentName(a)} thumbnail />
              ))}
            </div>
          )}
          <div className="bubble-text">
            {msg.content && <Markdown text={displayUserPersonaPlaceholder(msg.content, userPersonaName)} mentionNames={mentionNames} skillCommands={skillCommands} />}
          </div>
          <MessageActionRow msg={msg} session={session} />
        </div>
      </div>
    </div>
  );
}

function formatExecutionDuration(milliseconds: number): string {
  const seconds = Math.max(0, milliseconds) / 1000;
  if (seconds < 10) return seconds.toFixed(1);
  return String(Math.round(seconds));
}

function ExecutionTrace({
  messages,
  session,
  callsByMessageId,
  toolResultsByCallId,
  mentionNames,
  live,
  turnStreaming,
}: {
  messages: ChatMessage[];
  session: ChatSession;
  callsByMessageId: Map<number, ToolCallRecord[]>;
  toolResultsByCallId: Map<string, ChatMessage[]>;
  mentionNames: string[];
  live: boolean;
  turnStreaming: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const startedAt = messages[0]?.timestamp ?? now;
  // 带工具调用的正文始终保留在可折叠的执行轨迹里；气泡本身也同时保留。
  const traceBodyIds = new Set(toolCallBodyMessages(messages, callsByMessageId)
    .map((message) => message.id)
    .filter((id): id is number => id != null));
  const executionSteps = messages.flatMap((message) => {
    const toolCalls = message.id == null ? [] : (callsByMessageId.get(message.id) ?? []);
    return [
      ...(message.thinkingContent ? [{ kind: 'thinking' as const, message }] : []),
      ...(message.id != null && traceBodyIds.has(message.id)
        ? [{ kind: 'body' as const, message }]
        : []),
      ...toolCalls.map((toolCall) => ({ kind: 'tool' as const, message, toolCall })),
    ];
  });
  const allToolCalls = executionSteps.flatMap((step) => step.kind === 'tool' ? [step.toolCall] : []);
  const resultTimestamps = allToolCalls.flatMap((toolCall) =>
    (toolResultsByCallId.get(toolCall.id) ?? []).map((result) => result.timestamp),
  );
  const lastResultAt = resultTimestamps.length > 0 ? Math.max(...resultTimestamps) : null;
  const lastMessage = messages[messages.length - 1];
  const completedAt = Math.max(
    lastMessage?.timestamp ?? startedAt,
    ...messages.map((message) => message.timestamp + (message.latencyMs ?? 0)),
    lastResultAt ?? startedAt,
  );
  const executing = turnStreaming && allToolCalls.some(
    (toolCall) => (toolResultsByCallId.get(toolCall.id) ?? []).length === 0,
  );
  const running = live || executing;

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [running]);

  const durationMs = running ? now - startedAt : completedAt - startedAt;

  return (
    <div className={`execution-trace ${running ? 'running' : ''}`}>
      <button className="execution-trace-head" onClick={() => setOpen(!open)}>
        {running ? <span className="spinner" style={{ width: 12, height: 12 }} /> : <Icon name="check" size={13} />}
        <span className="execution-trace-title">
          {running
            ? t('chat.executionRunning', { seconds: formatExecutionDuration(durationMs) })
            : t('chat.executionDone', { seconds: formatExecutionDuration(durationMs) })}
        </span>
        <span className="app-caret collp-arrow" aria-hidden="true" style={{ transform: open ? 'rotate(180deg)' : undefined }} />
      </button>
      {open && (
        <div className="execution-trace-body">
          {executionSteps.map((step, index) => {
            if (step.kind === 'thinking') {
              return (
                <div
                  className="execution-trace-thinking"
                  key={`thinking-${step.message.id ?? index}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onPointerMove={(event) => event.stopPropagation()}
                  onPointerUp={(event) => event.stopPropagation()}
                  onPointerCancel={(event) => event.stopPropagation()}
                  onContextMenu={(event) => event.stopPropagation()}
                >
                  <div className="execution-trace-section-title">{t('chat.thinking')}</div>
                  <div className="execution-trace-thinking-content">
                    <Markdown text={step.message.thinkingContent ?? ''} mathEnabled={false} />
                  </div>
                </div>
              );
            }
            if (step.kind === 'body') {
              return (
                <div
                  className="execution-trace-message"
                  key={`body-${step.message.id ?? index}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onPointerMove={(event) => event.stopPropagation()}
                  onPointerUp={(event) => event.stopPropagation()}
                  onPointerCancel={(event) => event.stopPropagation()}
                  onContextMenu={(event) => event.stopPropagation()}
                >
                  <div className="execution-trace-section-title">{t('chat.traceBody')}</div>
                  <div className="execution-trace-message-content">
                    <Markdown text={trimEdgeNewlines(step.message.content)} mentionNames={mentionNames} />
                  </div>
                </div>
              );
            }
            return (
              <div className="tool-calls" key={`tool-${step.toolCall.id || index}`}>
                <ToolCallCard
                  tc={step.toolCall}
                  sourceMessage={step.message}
                  session={session}
                  executing={turnStreaming && (toolResultsByCallId.get(step.toolCall.id) ?? []).length === 0}
                  results={toolResultsByCallId.get(step.toolCall.id) ?? []}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ToolCallCard({
  tc,
  sourceMessage,
  session,
  executing,
  results,
}: {
  tc: ToolCallRecord;
  sourceMessage: ChatMessage;
  session: ChatSession;
  executing: boolean;
  results: ChatMessage[];
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const longPressProps = useMessageLongPress(sourceMessage, session);
  const stopToolGesturePropagation = (event: ReactPointerEvent<HTMLElement>) => event.stopPropagation();
  const formattedArgs = useMemo(() => {
    if (!open) return '';
    return prettyJson(tc.argumentsJson);
  }, [open, tc.argumentsJson]);
  const hasResult = results.length > 0;
  const isError = results.some((r) => r.content.startsWith('ERROR:') || r.content.startsWith('CANCELLED:'));
  // 展示类工具（file_display）结果：去掉 DISPLAY_REF / OK 前缀再拼展示文本
  const displayRef = results.find((r) => r.displayRef)?.displayRef ?? null;
  const resultText = results
    .map((r) => {
      if (r.displayRef && parseStoredDisplayRef(r.displayRef)) {
        return r.content.replace(/^DISPLAY_REF: [^\n]*\n?/, '');
      }
      return r.content;
    })
    .join('\n');
  const statusClass = executing ? 'executing' : hasResult ? (isError ? 'has-error' : 'has-result') : '';
  return (
    <div
      className={`tool-call ${statusClass}`}
      {...longPressProps}
      onPointerDown={(event) => {
        longPressProps.onPointerDown(event);
        stopToolGesturePropagation(event);
      }}
      onPointerMove={(event) => {
        longPressProps.onPointerMove(event);
        stopToolGesturePropagation(event);
      }}
      onPointerUp={(event) => {
        longPressProps.onPointerUp(event);
        stopToolGesturePropagation(event);
      }}
      onPointerCancel={(event) => {
        longPressProps.onPointerCancel();
        stopToolGesturePropagation(event);
      }}
      onContextMenu={(event) => {
        longPressProps.onContextMenu(event);
        event.stopPropagation();
      }}
    >
      <button
        className="execution-trace-tool-title"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        {!hasResult && (
          <span className="tool-card-icon">
            {executing ? <span className="spinner" style={{ width: 12, height: 12 }} /> : '🔧'}
          </span>
        )}
        <span className="execution-trace-section-title">{t('chat.toolCall', { name: tc.name })}</span>
      </button>
      {(hasResult || open) && (
        <div className={`tool-card ${statusClass}`}>
          {/* 未展开时展示工具调用结果摘要行（单行折叠，便于扫读） */}
          {hasResult && !open && (
            <div className={`tool-card-result-line ${isError ? 'err' : ''}`}>
              <Icon name={isError ? 'cancel' : 'check'} size={12} />
              <span className="tool-card-result-text">{resultText.trim().split('\n').filter(Boolean).slice(0, 2).join(' · ') || resultText.replace(/\s+/g, ' ').slice(0, 160)}{resultText.length > 160 ? '…' : ''}</span>
              {displayRef && <FileDisplayViewButton displayRef={displayRef} />}
            </div>
          )}
          {open && (
            <div className="tool-card-body">
              <pre className="tool-args">{formattedArgs}</pre>
              {hasResult && (
                <div className={`tool-result ${isError ? 'err' : ''}`}>
                  <Icon name={isError ? 'cancel' : 'check'} size={13} />
                  <span className="tool-result-text">{resultText.length > 2000 ? resultText.slice(0, 2000) + '…' : resultText}</span>
                  {displayRef && <FileDisplayViewButton displayRef={displayRef} />}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================
// 输入区
// ============================================================

export function ChatInput({ sessionId }: { sessionId: number }) {
  const t = useT();
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<{ dataUrl: string; name: string }[]>([]);
  const [showCmd, setShowCmd] = useState(false);
  const [showMention, setShowMention] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const mentionRef = useRef<HTMLDivElement>(null);
  const richRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const imeComposingRef = useRef(false);
  const imeJustEndedRef = useRef(false);
  const [typing, setTyping] = useState(false);
  const [showModels, setShowModels] = useState(false);
  const [skillShortcuts, setSkillShortcuts] = useState<SkillShortcut[]>([]);
  const [sendChargeState, setSendChargeState] = useState<'idle' | 'charging' | 'charged' | 'impact'>('idle');
  const fileRef = useRef<HTMLInputElement>(null);
  const sendChargeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendChargedRef = useRef(false);
  const suppressSendClickRef = useRef(false);
  const sendPointerStartRef = useRef<{ x: number; y: number } | null>(null);
  const sendMessage = useStore((s) => s.sendMessage);
  const addToast = useStore((s) => s.addToast);
  const streaming = useStore((s) => s.streaming.sessionId != null);
  const isIosNative = Capacitor.getPlatform() === 'ios';
  const stopStreaming = useStore((s) => s.stopStreaming);
  const session = useStore((s) => s.sessions.find((x) => x.id === sessionId));
  const commandNpc = useStore((s) => session?.associatedId != null ? s.npcs.find((npc) => npc.id === session.associatedId) : undefined);
  const tavernKeeper = session?.mode === 'NPC' && commandNpc != null && isTavernKeeper(commandNpc);
  const providers = useStore((s) => s.providers);
  const defaultModel = useStore((s) => s.settings?.defaultModel?.trim() || '');
  const defaultProviderId = useStore((s) => s.settings?.defaultProviderId ?? null);
  const nsfwEnabled = useStore((s) => s.settings?.nsfwMode === true);
  const starUnlock = useGithubStarUnlock();
  const starUnlocked = starUnlock !== null;
  const modelLabelRef = useRef<HTMLSpanElement>(null);
  const [isModelLabelTruncated, setIsModelLabelTruncated] = useState(false);
  const displayedModelName = defaultModel ? displayModelName(providers, defaultModel, defaultProviderId) : t('chat.chooseModel');
  const composerPlaceholder = session?.mode === 'GROUP' ? t('chat.phGroup') : t('chat.phSingle');
  const magicCommandHint = session
    ? t('chat.hintMagicCommands', { commands: supportedMagicCommandTexts(session.mode, nsfwEnabled).join(' · ') })
    : '';

  // 输入框随内容长高；单行最小高度与 6 行上限都由 CSS 的 min/max-height 控制。
  const resizeComposer = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    const rich = richRef.current;
    if (rich) {
      rich.scrollTop = el.scrollTop;
      rich.scrollLeft = el.scrollLeft;
    }
  }, []);

  useLayoutEffect(() => {
    resizeComposer();
  }, [resizeComposer, text]);

  // 输入区是悬浮卡片：消息区按它的实际高度留出可滚动空间，内容仍从卡片下方透出。
  useLayoutEffect(() => {
    const composer = composerRef.current;
    const container = composer?.closest('.chat-main-col');
    if (!composer || !(container instanceof HTMLElement)) return;
    const sync = () => {
      container.style.setProperty('--composer-height', `${composer.getBoundingClientRect().height}px`);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') {
      return () => { container.style.removeProperty('--composer-height'); };
    }
    const observer = new ResizeObserver(sync);
    observer.observe(composer);
    return () => {
      observer.disconnect();
      container.style.removeProperty('--composer-height');
    };
  }, []);

  // 侧栏开合、窗口缩放会改变输入框宽度和换行。
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || typeof ResizeObserver === 'undefined') return;
    // 宽度变化（侧栏开合 / 窗口缩放）会改变换行；高度变化不必重算，
    // 以避免 ResizeObserver 与自身写入高度相互触发。
    let lastWidth = textarea.clientWidth;
    const textareaObserver = new ResizeObserver(() => {
      if (textarea.clientWidth === lastWidth) return;
      lastWidth = textarea.clientWidth;
      resizeComposer();
    });
    textareaObserver.observe(textarea);
    return () => textareaObserver.disconnect();
  }, [resizeComposer]);

  useEffect(() => {
    if (!tavernKeeper) {
      setSkillShortcuts([]);
      return;
    }
    let active = true;
    listInstalledSkills()
      .then((skills) => { if (active) setSkillShortcuts(availableSkillShortcuts(skills)); })
      .catch(() => { if (active) setSkillShortcuts([]); });
    return () => { active = false; };
  }, [tavernKeeper, showCmd]);

  useLayoutEffect(() => {
    const label = modelLabelRef.current;
    if (!label) return;

    const updateTruncation = () => setIsModelLabelTruncated(label.scrollWidth > label.clientWidth);
    updateTruncation();
    const observer = new ResizeObserver(updateTruncation);
    observer.observe(label);
    return () => observer.disconnect();
  }, [displayedModelName]);

  const bareSkillShortcut = attachments.length === 0
    ? skillShortcuts.find((skill) => skill.command.toLowerCase() === text.trim().toLowerCase())
    : undefined;
  const hasMessageContent = text.trim().length > 0 || attachments.length > 0;
  const canSend = hasMessageContent && !bareSkillShortcut;
  const inputIsMagicCommand = session
    ? parseMagicCommand(text, attachments.length > 0, session.mode, nsfwEnabled, skillShortcuts) != null
    : false;

  const doSend = (withNsfw = false, onSent?: () => void) => {
    if (document.documentElement.hasAttribute('data-manual-four-require-charge') && !withNsfw) return;
    if (bareSkillShortcut) {
      addToast(t('chat.skillQueryRequired', { command: bareSkillShortcut.command }), 'error');
      return;
    }
    if (!canSend || typing) return;
    if (streaming) return;
    const sendingText = text.trim();
    const sendingAttachments = [...attachments];
    setText('');
    setAttachments([]);
    setShowCmd(false);
    setShowMention(false);
    setTyping(true);
    const send = async () => {
      if (withNsfw) await sendMessage('/nsfw');
      await sendMessage(
        sendingText,
        sendingAttachments.map((a) => a.dataUrl),
        sendingAttachments.map((a) => a.name)
      );
      window.dispatchEvent(new CustomEvent('th-opening-message-sent'));
      onSent?.();
    };
    send().catch((error: unknown) => {
      // 发送链路本身也可能失败（例如另一个浏览器持有了写锁）：不能静默丢掉
      // 用户输入，恢复草稿并提示原因。
      console.error('Failed to send message', error);
      setText((current) => current || sendingText);
      addToast(t('toast.genFailed', { msg: error instanceof Error ? error.message : String(error) }), 'error');
    }).finally(() => {
      setTyping(false);
    });
  };

  const cancelSendCharge = () => {
    if (sendPointerStartRef.current) suppressSendClickRef.current = true;
    if (sendChargeTimerRef.current) clearTimeout(sendChargeTimerRef.current);
    sendChargeTimerRef.current = null;
    sendChargedRef.current = false;
    sendPointerStartRef.current = null;
    if (navigator.vibrate) navigator.vibrate(0);
    setSendChargeState('idle');
  };

  const startSendCharge = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!nsfwEnabled || !canSend || typing || streaming || e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    sendChargedRef.current = false;
    suppressSendClickRef.current = false;
    sendPointerStartRef.current = { x: e.clientX, y: e.clientY };
    setSendChargeState('charging');
    sendChargeTimerRef.current = setTimeout(() => {
      sendChargeTimerRef.current = null;
      // 蓄力破甲是点亮星星后才开放的功能；交互式引导里的演示不受限制。
      const guideDemo = document.documentElement.hasAttribute('data-manual-four-require-charge');
      if (!guideDemo && !isGithubStarUnlocked()) {
        sendChargedRef.current = false;
        suppressSendClickRef.current = true;
        sendPointerStartRef.current = null;
        if (navigator.vibrate) navigator.vibrate(0);
        setSendChargeState('idle');
        requestStarUnlock();
        return;
      }
      sendChargedRef.current = true;
      suppressSendClickRef.current = true;
      setSendChargeState('charged');
      if (navigator.vibrate) navigator.vibrate([45, 35, 45, 35, 45, 35, 45, 35, 45, 35, 45]);
    }, 900);
  };

  const moveSendCharge = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const start = sendPointerStartRef.current;
    if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 12) return;
    cancelSendCharge();
  };

  const releaseSendCharge = () => {
    if (!sendPointerStartRef.current) return;
    const wasCharged = sendChargedRef.current;
    const shouldSendNsfw = wasCharged && !inputIsMagicCommand;
    if (sendChargeTimerRef.current) clearTimeout(sendChargeTimerRef.current);
    sendChargeTimerRef.current = null;
    sendChargedRef.current = false;
    sendPointerStartRef.current = null;
    if (navigator.vibrate) navigator.vibrate(0);
    if (!wasCharged) {
      setSendChargeState('idle');
      return;
    }
    setSendChargeState('impact');
    doSend(shouldSendNsfw, shouldSendNsfw
      ? () => window.dispatchEvent(new CustomEvent('th-manual-four-charged-sent'))
      : undefined);
    setTimeout(() => setSendChargeState('idle'), 420);
  };

  useEffect(() => {
    const prefill = (event: Event) => {
      const question = (event as CustomEvent<string>).detail;
      if (question) setText(question);
    };
    window.addEventListener('th-opening-prefill', prefill);
    return () => window.removeEventListener('th-opening-prefill', prefill);
  }, []);

  useEffect(() => () => {
    if (sendChargeTimerRef.current) clearTimeout(sendChargeTimerRef.current);
    if (navigator.vibrate) navigator.vibrate(0);
  }, []);

  // 输入区 @ 自动补全（仅在群聊、且匹配到成员时展示；不支持 @自己）
  const sessionParticipants = useStore((s) => s.participants[sessionId] ?? []);
  const groupMembers = useMemo(() => {
    return sessionParticipants
      .filter((p) => p.kind === 'NPC')
      .map((p) => p.displayName)
      .sort((a, b) => a.length - b.length);
  }, [sessionParticipants]);
  const mentionCandidates = useMemo(() => {
    if (!showMention || session?.mode !== 'GROUP') return [];
    const q = mentionQuery.trim().toLowerCase();
    return groupMembers.filter((n) => !q || n.toLowerCase().includes(q));
  }, [showMention, mentionQuery, groupMembers, session?.mode]);
  const composerRichNodes = useMemo(
    () => renderComposerRichNodes(text, session?.mode === 'GROUP' ? groupMembers : [], session?.mode, nsfwEnabled, skillShortcuts),
    [session?.mode, text, groupMembers, nsfwEnabled, skillShortcuts]
  );
  const [activeMentionIdx, setActiveMentionIdx] = useState(0);
  const cmdRef = useRef<HTMLDivElement>(null);
  const [activeCmdIdx, setActiveCmdIdx] = useState(0);

  const closeMention = () => {
    setShowMention(false);
    setMentionQuery('');
    setActiveMentionIdx(0);
  };

  const applyMention = (name: string) => {
    if (!textareaRef.current) return;
    const el = textareaRef.current;
    const pos = el.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const after = text.slice(pos);
    const atIdx = before.lastIndexOf('@');
    if (atIdx < 0) return;
    const hasSpaceAfter = /^\s/.test(after);
    const suffix = hasSpaceAfter ? '' : ' ';
    const next = before.slice(0, atIdx) + `@${name}` + suffix + after;
    setText(next);
    closeMention();
    requestAnimationFrame(() => {
      el.focus();
      const caret = before.slice(0, atIdx).length + name.length + 1 + suffix.length;
      el.setSelectionRange(caret, caret);
    });
  };

  const detectMention = (value: string, caret: number) => {
    if (session?.mode !== 'GROUP') {
      setShowMention(false);
      return;
    }
    if (caret < 0 || caret > value.length) {
      setShowMention(false);
      return;
    }
    const before = value.slice(0, caret);
    const m = /(?:^|[^A-Za-z0-9_@])(@[\u4e00-\u9fa5A-Za-z0-9_]{0,30})$/.exec(before);
    if (!m) {
      setShowMention(false);
      return;
    }
    const q = m[1].slice(1).toLowerCase();
    // 仅在查询词变化（含面板首次打开）时重置选中项；
    // 否则方向键选中后紧跟的 onKeyUp 会把高亮打回第一项（“选不中”/“跳回去”问题）
    if (!(showMention && q === mentionQuery)) setActiveMentionIdx(0);
    setMentionQuery(q);
    setShowMention(true);
  };

  // 拖放 / 粘贴附件
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (streaming) return;
      const files = e.clipboardData?.files;
      if (files && files.length > 0 && files[0].type.startsWith('image')) {
        e.preventDefault();
        const f = files[0];
        readFileAsDataUrl(f).then((url) => setAttachments((a) => [...a, { dataUrl: url, name: f.name || translate('chat.pasteImage', { ext: f.type.split('/')[1] || 'png' }) }]));
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [streaming]);

  useEffect(() => {
    if (!streaming) return;
    setShowCmd(false);
    setShowMention(false);
    setShowModels(false);
  }, [streaming]);

  // 点击自动补全面板外部时关闭
  useEffect(() => {
    if (!showMention) return;
    const onDoc = (e: MouseEvent) => {
      if (mentionRef.current && !mentionRef.current.contains(e.target as Node)) closeMention();
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [showMention]);

  // 键盘选中项滚动到可视区（@ 点名 / 魔法指令候选）
  useEffect(() => {
    if (!showMention || !mentionRef.current) return;
    mentionRef.current.querySelector('.mention-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [activeMentionIdx, showMention]);

  useEffect(() => {
    if (!showCmd || !cmdRef.current) return;
    cmdRef.current.querySelector('.cmd-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [activeCmdIdx, showCmd]);

  // 输入区 / 魔法指令自动补全候选 + 键盘选中项（列表缩短时自动收敛）
  const cmdCandidates = useMemo(
    () => suggestMagicCommands(text, session?.mode, nsfwEnabled, skillShortcuts),
    [text, session?.mode, nsfwEnabled, skillShortcuts],
  );
  const cmdIdx = Math.min(activeCmdIdx, Math.max(0, cmdCandidates.length - 1));

  const applyCommand = (cmd: string) => {
    setText(cmd);
    setShowCmd(false);
    setActiveCmdIdx(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(cmd.length, cmd.length);
    });
  };

  return (
    <div ref={composerRef} className={`composer${attachments.length > 0 ? ' has-attachments' : ''}`}>
      {attachments.length > 0 && (
        <div className="attach-preview">
          {attachments.map((a, i) => (
            <AttachCard
              key={i}
              src={a.dataUrl}
              name={a.name}
              compact
              onRemove={() => setAttachments(attachments.filter((_, j) => j !== i))}
            />
          ))}
        </div>
      )}
      {showCmd && cmdCandidates.length > 0 && (
        <div className="cmd-menu" ref={cmdRef}>
          {cmdCandidates.map((c, i) => (
            <button
              key={c.text}
              className={`cmd-item ${i === cmdIdx ? 'active' : ''}`}
              onMouseEnter={() => setActiveCmdIdx(i)}
              onClick={() => {
                setText(c.text);
                setShowCmd(false);
                setActiveCmdIdx(0);
              }}
            >
              <span className="cmd-text">{c.text}</span>
              <span className="cmd-desc">{c.description}</span>
            </button>
          ))}
        </div>
      )}
      {showModels && (
        <ModelPickerPanel onClose={() => setShowModels(false)} />
      )}
      {isIosNative && streaming && (
        <div
          role="status"
          style={{ padding: '0 12px 6px', fontSize: 11, lineHeight: 1.45, color: 'var(--text-dim)', textAlign: 'center' }}
        >
          {t('chat.iosBackgroundHint')}
        </div>
      )}
      <div className="composer-box">
        <div className="composer-input-wrap">
          {composerRichNodes.length > 0 && (
            <div
              className="composer-rich"
              ref={richRef}
              aria-hidden
            >
              {composerRichNodes}
            </div>
          )}
          <textarea
            ref={textareaRef}
            className={composerRichNodes.length > 0 ? 'with-rich' : ''}
            value={text}
            disabled={streaming}
            onChange={(e) => {
              const v = e.target.value;
              setText(v);
              const cmdOpen = v.startsWith('/') && !v.includes('\n');
              setShowCmd(cmdOpen);
              // 面板重新打开时选中回到第一项
              if (cmdOpen && !showCmd) setActiveCmdIdx(0);
              detectMention(v, e.target.selectionStart ?? v.length);
            }}
            onCompositionStart={() => {
              imeComposingRef.current = true;
              imeJustEndedRef.current = false;
            }}
            onCompositionEnd={() => {
              imeComposingRef.current = false;
              imeJustEndedRef.current = true;
              window.setTimeout(() => { imeJustEndedRef.current = false; }, 0);
            }}
            onKeyDown={(e) => {
              const suppressImeEnter = shouldSuppressImeEnter(
                { key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode },
                { composing: imeComposingRef.current, justEnded: imeJustEndedRef.current },
              );
              const composing = e.nativeEvent.isComposing || imeComposingRef.current;
              if (suppressImeEnter) {
                if (!composing && e.nativeEvent.keyCode !== 229) e.preventDefault();
                return;
              }
              // 输入法组词期间不劫持方向键/回车（否则拼音候选选择被破坏）
              const mentionOpen = !composing && showMention && mentionCandidates.length > 0;
              // 仅在输入仍是「前缀」时拦截回车/Tab；键入完整命令（如 /new）时回车直接发送
              const cmdOpen =
                !composing &&
                showCmd &&
                cmdCandidates.length > 0 &&
                cmdCandidates.some((c) => c.text !== text);
              if (mentionOpen || cmdOpen) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  if (mentionOpen) {
                    setActiveMentionIdx((idx) => (idx + 1) % mentionCandidates.length);
                  } else {
                    setActiveCmdIdx((idx) => (idx + 1) % cmdCandidates.length);
                  }
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (mentionOpen) {
                    setActiveMentionIdx((idx) => (idx - 1 + mentionCandidates.length) % mentionCandidates.length);
                  } else {
                    setActiveCmdIdx((idx) => (idx - 1 + cmdCandidates.length) % cmdCandidates.length);
                  }
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  if (mentionOpen) {
                    applyMention(mentionCandidates[activeMentionIdx]);
                  } else {
                    applyCommand(cmdCandidates[cmdIdx].text);
                  }
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  if (mentionOpen) {
                    closeMention();
                  } else {
                    setShowCmd(false);
                    setActiveCmdIdx(0);
                  }
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey && !composing) {
                e.preventDefault();
                doSend();
              }
              if (e.key === 'Escape') {
                setShowCmd(false);
                setActiveCmdIdx(0);
                closeMention();
              }
            }}
            onScroll={(e) => {
              const rich = richRef.current;
              if (!rich) return;
              rich.scrollTop = e.currentTarget.scrollTop;
              rich.scrollLeft = e.currentTarget.scrollLeft;
            }}
            onClick={(e) => detectMention(text, e.currentTarget.selectionStart ?? text.length)}
            onKeyUp={(e) => detectMention(text, e.currentTarget.selectionStart ?? text.length)}
            aria-label={composerPlaceholder}
            placeholder={composerPlaceholder}
            rows={1}
          />
          {showMention && mentionCandidates.length > 0 && (
            <div className="mention-pop" ref={mentionRef}>
              <div className="mention-pop-head">{t('chat.mentionHead')}</div>
              {mentionCandidates.map((n, i) => (
                <button
                  key={n}
                  className={`mention-item ${i === activeMentionIdx ? 'active' : ''}`}
                  onMouseEnter={() => { setActiveMentionIdx(i); }}
                  onClick={() => applyMention(n)}
                >
                  <span className="mention-item-at">@</span>
                  {n}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="composer-actions">
          {/* 模型选择器：操作栏左侧，弹出列表（非弹窗） */}
          <div className="composer-model">
            <button
              data-opening-target="model-button"
              className={`composer-model-btn ${showModels ? 'open' : ''}`}
              title={t('chat.selectModel')}
              aria-expanded={showModels}
              disabled={streaming}
              onClick={() => setShowModels(!showModels)}
            >
              <span
                ref={modelLabelRef}
                className={`composer-model-label ${isModelLabelTruncated ? 'truncated' : ''}`}
                title={defaultModel}
              >
                {displayedModelName}
              </span>
              <span className="app-caret composer-model-caret" aria-hidden="true" />
            </button>
          </div>
          <button
            className="icon-btn composer-attach"
            title={t('chat.attachTip')}
            disabled={streaming}
            onClick={() => fileRef.current?.click()}
          >
            <Icon name="image" size={18} />
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,video/*"
            multiple
            hidden
            disabled={streaming}
            onChange={(e) => {
              const files = e.target.files;
              if (files) {
                Array.from(files).forEach((f) => readFileAsDataUrl(f).then((url) => setAttachments((a) => [...a, { dataUrl: url, name: f.name }])));
              }
              e.target.value = '';
            }}
          />
          <div className="composer-actions-right">
            {streaming ? (
              <button className="btn btn-primary btn-round" onClick={stopStreaming} title={t('chat.stopTip')}>
                <Icon name="stop" size={15} />
              </button>
            ) : (
              <button
                data-opening-target="message-send"
                data-manual-four-target="charged-send"
                className={`btn btn-primary btn-round send-charge${sendChargeState !== 'idle' ? ` ${sendChargeState}` : ''}`}
                disabled={!hasMessageContent || typing}
                onClick={() => {
                  if (suppressSendClickRef.current) {
                    suppressSendClickRef.current = false;
                    return;
                  }
                  doSend();
                }}
                onPointerDown={startSendCharge}
                onPointerMove={moveSendCharge}
                onPointerUp={releaseSendCharge}
                onPointerCancel={cancelSendCharge}
                onContextMenu={(e) => {
                  if (nsfwEnabled) e.preventDefault();
                }}
                title={nsfwEnabled ? (starUnlocked ? t('chat.sendNsfwTip') : t('chat.sendNsfwLockedTip')) : t('chat.sendTip')}
                aria-label={nsfwEnabled ? (starUnlocked ? t('chat.sendNsfwTip') : t('chat.sendNsfwLockedTip')) : t('chat.sendTip')}
              >
                <span className="send-charge-ring" aria-hidden="true" />
                <Icon name="send" size={15} />
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="composer-hint">
        <span>{t('chat.hintSend')}</span>
        <span className="composer-hint-right">{magicCommandHint}{session?.mode === 'GROUP' ? t('chat.hintMention') : ''}</span>
      </div>
    </div>
  );
}

/** 模型选择下拉列表（弹出在输入框左侧上方） */
function ModelPickerPanel({ onClose }: { onClose: () => void }) {
  const t = useT();
  const settings = useStore((s) => s.settings);
  const models = useStore((s) => s.modelsList);
  const selectModel = useStore((s) => s.selectModel);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('.composer-model, .model-popover')) return;
      onClose();
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [onClose]);

  const selected = settings?.defaultModel?.trim() || '';
  const selectedProviderId = settings?.defaultProviderId ?? null;

  const pick = async (option: (typeof models)[number]) => {
    await selectModel(option);
    onClose();
  };

  return (
    <div className="model-popover card" ref={ref} onClick={(e) => e.stopPropagation()}>
      <div className="model-popover-head">
        <span>{t('chat.selectModel')}</span>
        <button className="icon-btn" onClick={onClose} title={t('common.close')}><Icon name="x" size={12} /></button>
      </div>
      {models.length === 0 ? (
        <div className="model-popover-empty">
          {t('chat.modelEmpty')}
        </div>
      ) : (
        <div className="model-popover-list">
          {models.map((option) => {
            const active = option.providerId === selectedProviderId && option.modelId === selected;
            const openingProviderValue = document.documentElement.getAttribute('data-opening-provider-id');
            const openingProviderId = openingProviderValue == null ? null : Number(openingProviderValue);
            const isOpeningModel = openingProviderId == null || openingProviderId === option.providerId;
            return (
              <button
                key={`${option.providerId}:${option.modelId}`}
                data-opening-target={isOpeningModel ? 'model-option' : undefined}
                className={`model-option ${active ? 'active' : ''}`}
                onClick={() => pick(option)}
              >
                <span className="model-option-dot">{active ? '●' : '○'}</span>
                <span className="model-option-name" title={option.modelId}>{option.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// ============================================================
// 消息操作菜单（右键：编辑 / 重新生成 / 原始日志 / 分叉）
// ============================================================

type CompressionMenuSource = {
  x: number;
  y: number;
  summary?: string;
  rawLog?: RawLogData;
  title: string;
};

let msgMenuState:
  | { x: number; y: number; msg: ChatMessage; session: ChatSession }
  | CompressionMenuSource
  | null = null;
let msgMenuListeners: Array<() => void> = [];
function notifyMsgMenu() {
  msgMenuListeners.forEach((fn) => fn());
}
function openMsgMenu(e: React.MouseEvent, msg: ChatMessage, session: ChatSession) {
  if (window.matchMedia('(pointer: coarse)').matches) clearTextSelection();
  openMsgMenuAt({ x: e.clientX, y: e.clientY }, msg, session);
}
function openMsgMenuAt(point: { x: number; y: number }, msg: ChatMessage, session: ChatSession) {
  msgMenuState = { ...fixedViewportPoint(point), msg, session };
  notifyMsgMenu();
}
function openCompressionMenu(e: React.MouseEvent, summary: string | undefined, rawLog: RawLogData | undefined, title: string) {
  msgMenuState = { ...fixedViewportPoint({ x: e.clientX, y: e.clientY }), summary, rawLog, title };
  notifyMsgMenu();
}
function closeMsgMenu() {
  msgMenuState = null;
  notifyMsgMenu();
}

// ---- 消息编辑弹窗状态（由全局消息菜单打开） ----
let editingMsgState: { msg: ChatMessage; session: ChatSession } | null = null;
let forkMsgState: { msg: ChatMessage; session: ChatSession } | null = null;
let rawLogState: { data: RawLogData; title: string; filename: string } | null = null;
function startEditingMsg(msg: ChatMessage, session: ChatSession) {
  editingMsgState = { msg, session };
  closeMsgMenu();
}
function stopEditingMsg() {
  editingMsgState = null;
  notifyMsgMenu();
}
function startForkingMsg(msg: ChatMessage, session: ChatSession) {
  forkMsgState = { msg, session };
  closeMsgMenu();
  notifyMsgMenu();
}
function stopForkingMsg() {
  forkMsgState = null;
  notifyMsgMenu();
}
function setRawLogState(rawLog: typeof rawLogState) {
  rawLogState = rawLog;
  notifyMsgMenu();
}

type MessageAction = { label: string; icon: string; onClick: () => void | Promise<void> };

function useMessageActions(msg: ChatMessage, session: ChatSession): MessageAction[] {
  const t = useT();
  const regenerateMessage = useStore((s) => s.regenerateMessage);
  const speakMessage = useStore((s) => s.speakMessage);
  const addToast = useStore((s) => s.addToast);
  const messages = useStore((s) => s.messages);
  const npcs = useStore((s) => s.npcs);
  const actions: MessageAction[] = [];

  if (msg.content.trim()) {
    actions.push({
      label: t('chat.copyMsg'),
      icon: 'copy',
      onClick: async () => {
        const copied = await copyText(msg.content);
        addToast(copied ? t('toast.copied') : t('toast.copyFailed'));
      },
    });
    if (msg.role === 'assistant') {
      actions.push({
        label: t('chat.readMsg'),
        icon: 'speaker',
        onClick: () => speakMessage(msg.content),
      });
    }
  }
  if (msg.role === 'user' || msg.role === 'assistant') {
    actions.push({
      label: t('chat.editMsg'),
      icon: 'pencil',
      onClick: () => startEditingMsg(msg, session),
    });
  }
  const isOpeningGreeting = msg.isOpeningGreeting
    ?? (msg.role === 'assistant'
      && messages[msg.sessionId]?.find((message) => message.role === 'assistant')?.id === msg.id
      && npcs.some((npc) => npc.id === msg.speakerParticipantId && [npc.greeting, ...(npc.alternateGreetings ?? [])].includes(msg.content)));
  if (msg.role === 'assistant' && !isOpeningGreeting) {
    actions.push({
      label: t('chat.regenerate'),
      icon: 'refresh',
      onClick: () => regenerateMessage(msg.id!),
    });
  }
  if (msg.rawRequestBody || msg.rawResponseBody || msg.rawLogAvailable) {
    actions.push({
      label: t('chat.viewRaw'),
      icon: 'file',
      onClick: async () => {
        const rawLog = msg.rawRequestBody || msg.rawResponseBody
          ? msg
          : await db.messages.getRawLog(msg.id!);
        if (rawLog) {
          setRawLogState({
            data: { ...rawLog, id: msg.id, role: msg.role },
            title: t('chat.rawLogTitle', { id: msg.id ?? '' }),
            filename: `raw-log-${msg.id}.txt`,
          });
        }
      },
    });
  }
  actions.push({
    label: t('chat.fork'),
    icon: 'git-branch',
    onClick: () => startForkingMsg(msg, session),
  });

  return actions;
}

export function MessageMenu() {
  const [, force] = useState(0);
  const t = useT();
  const addToast = useStore((s) => s.addToast);
  const [compressionSummary, setCompressionSummary] = useState<{ content: string; title: string } | null>(null);
  const editingMessage = editingMsgState;
  const forkMessage = forkMsgState;
  const rawLog = rawLogState;

  useEffect(() => {
    const fn = () => force((n) => n + 1);
    msgMenuListeners.push(fn);
    return () => {
      msgMenuListeners = msgMenuListeners.filter((f) => f !== fn);
    };
  }, []);

  if (editingMessage) {
    return <MessageEditorModal msg={editingMessage.msg} session={editingMessage.session} onDone={stopEditingMsg} />;
  }

  if (forkMessage) {
    return <ForkMessageModal msg={forkMessage.msg} session={forkMessage.session} onDone={stopForkingMsg} />;
  }

  // 原始日志弹窗（独立状态，优先于右键菜单）
  if (rawLog) {
    return (
      <RawLogModal
        rawLog={rawLog.data}
        title={rawLog.title}
        onClose={() => setRawLogState(null)}
        onExport={async () => {
          try {
            const raw = buildRawLog(rawLog.data);
            const result = await saveTextFile(raw, 'text/plain', rawLog.filename);
            if (result === 'canceled') {
              addToast(t('toast.exportCanceled'));
            } else {
              addToast(t('toast.rawExported'));
              setRawLogState(null);
            }
          } catch (error) {
            addToast(t('toast.shareFailed', { msg: (error as Error).message }), 'error');
          }
        }}
      />
    );
  }

  if (compressionSummary) {
    return (
      <Modal onClose={() => setCompressionSummary(null)} size="wide">
        <div className="modal-head">
          <span>{compressionSummary.title}</span>
          <button className="icon-btn" onClick={() => setCompressionSummary(null)} aria-label={t('common.close')}>×</button>
        </div>
        <div className="compression-summary-body"><Markdown text={compressionSummary.content} /></div>
      </Modal>
    );
  }

  if (!msgMenuState) return null;
  if (!('msg' in msgMenuState)) {
    const { x, y, summary, rawLog: compressionRawLog, title } = msgMenuState;
    return (
      <PopoverMenu key={`${x}:${y}:compress`} point={{ x, y }} onClose={closeMsgMenu}>
        <button
          className="msg-menu-item"
          disabled={!summary}
          onClick={() => {
            if (summary) setCompressionSummary({ content: summary, title });
            closeMsgMenu();
          }}
        >
          <Icon name="eye" size={13} /> {t('chat.viewMemory')}
        </button>
        <button
          className="msg-menu-item"
          disabled={!compressionRawLog?.rawRequestBody && !compressionRawLog?.rawResponseBody}
          onClick={() => {
            if (compressionRawLog) setRawLogState({ data: compressionRawLog, title, filename: 'raw-log-context-compression.txt' });
            closeMsgMenu();
          }}
        >
          <Icon name="file" size={13} /> {t('chat.viewRaw')}
        </button>
      </PopoverMenu>
    );
  }
  const { x, y, msg, session } = msgMenuState;
  return <MessageActionsPopover key={`${x}:${y}:${msg.id ?? ''}`} x={x} y={y} msg={msg} session={session} />;
}

function MessageActionsPopover({ x, y, msg, session }: { x: number; y: number; msg: ChatMessage; session: ChatSession }) {
  const t = useT();
  const actions = useMessageActions(msg, session);

  return (
    <PopoverMenu point={{ x, y }} onClose={closeMsgMenu}>
      {actions.map((action) => (
        <button
          key={action.label}
          className="msg-menu-item"
          onClick={() => {
            closeMsgMenu();
            void action.onClick();
          }}
        >
          <Icon name={action.icon} size={13} /> {action.label}
        </button>
      ))}
      {actions.length === 0 && <div className="chat-no-actions">{t('chat.noActions')}</div>}
    </PopoverMenu>
  );
}

type RawLogData = Pick<ChatMessage, 'rawRequestBody' | 'rawResponseBody'> & Partial<Pick<ChatMessage, 'id' | 'role'>>;

/** 原始日志弹窗：将响应 JSON 展示为完整回复，便于阅读 */
function RawLogModal({ rawLog, title, onClose, onExport }: { rawLog: RawLogData; title: string; onClose: () => void; onExport: () => void }) {
  const t = useT();
  const req = rawLog.rawRequestBody ? prettyJson(rawLog.rawRequestBody) : '';
  const merged = parseRawResponse(rawLog.rawResponseBody);

  const [tab, setTab] = useState<'request' | 'merged'>('request');
  const [autoWrap, setAutoWrap] = useState(true);

  return (
    <Modal onClose={onClose} size="wide" className="raw-log-modal">
      <div className="modal-head raw-modal-head">
        <span className="raw-modal-title">
          <Icon name="file" size={15} /> {title}
        </span>
        <div className="raw-tabs">
          <button className={`raw-tab ${tab === 'request' ? 'active' : ''}`} onClick={() => setTab('request')}>{t('chat.requestBody')}</button>
          <button className={`raw-tab ${tab === 'merged' ? 'active' : ''}`} onClick={() => setTab('merged')}>{t('chat.fullResponse')}</button>
        </div>
        <div className="raw-head-actions">
          <button
            className={`icon-btn ${autoWrap ? 'active' : ''}`}
            title={t(autoWrap ? 'display.disableWrap' : 'display.enableWrap')}
            aria-label={t(autoWrap ? 'display.disableWrap' : 'display.enableWrap')}
            aria-pressed={autoWrap}
            onClick={() => setAutoWrap((wrapped) => !wrapped)}
          >
            <Icon name="text-wrap" size={17} />
          </button>
          <button
            className="icon-btn"
            onClick={onExport}
            title={t('chat.exportTip')}
            aria-label={t('chat.exportTip')}
          >
            <Icon name="share" size={17} />
          </button>
          <button className="icon-btn" onClick={onClose}><Icon name="x" /></button>
        </div>
      </div>
      <div className="modal-body raw-log-body">
        <Suspense fallback={<div className="raw-empty">{t('display.loading')}</div>}>
          {tab === 'request' && (
            <CharacterBookEditor
              value={req || t('chat.noRequestBody')}
              placeholder={t('chat.requestBody')}
              readOnly
              lineWrapping={autoWrap}
              className="raw-log-editor"
            />
          )}
          {tab === 'merged' && (
            merged ? (
              <div className="raw-merged">
                <CharacterBookEditor
                  value={JSON.stringify(merged, null, 2)}
                  placeholder={t('chat.fullResponseJson')}
                  readOnly
                  lineWrapping={autoWrap}
                  className="raw-log-editor"
                />
              </div>
            ) : (
              <div className="raw-empty">{t('chat.noRawContent')}</div>
            )
          )}
        </Suspense>
      </div>
    </Modal>
  );
}

/** 从流式 SSE 原始行拼装出完整回复 JSON（合并所有分片）
 *  注意：rawResponseBody 存的是去掉 "data: " 前缀后的裸 JSON 行，
 *  因此这里同时兼容裸 JSON 行与带 data: 前缀的完整行。 */
interface ChoiceAccum {
  role?: string;
  content: string;
  reasoningContent: string;
  finish_reason?: string | null;
  toolCalls: Map<number, { id: string; type: string; name: string; args: string }>;
}

function assembleFullResponseJson(rawBody: string | null): Record<string, unknown> | null {
  if (!rawBody) return null;
  const lines = rawBody.split('\n');

  // 用于收集分片信息
  let merged: Record<string, unknown> = {};
  const choicesAccum = new Map<number, ChoiceAccum>();
  let usage: Record<string, unknown> | null = null;

  const applyChunk = (chunk: Record<string, unknown>) => {
    const id = chunk.id;
    const object = chunk.object;
    const created = chunk.created;
    const model = chunk.model;
    if (typeof id === 'string') merged.id = id;
    if (typeof object === 'string') merged.object = object;
    if (typeof created === 'number') merged.created = created;
    if (typeof model === 'string') merged.model = model;

    const choices = chunk.choices as Array<{ index?: number; delta?: Record<string, unknown>; finish_reason?: string | null }> | undefined;
    if (choices) {
      for (const c of choices) {
        const idx = c.index ?? 0;
        let acc = choicesAccum.get(idx);
        if (!acc) {
          acc = { content: '', reasoningContent: '', toolCalls: new Map() };
          choicesAccum.set(idx, acc);
        }
        const delta = c.delta ?? {};
        if (typeof delta.role === 'string' && !acc.role) acc.role = delta.role;
        if (typeof delta.content === 'string') acc.content += delta.content;
        if (typeof delta.reasoning_content === 'string') acc.reasoningContent += delta.reasoning_content;
        if (typeof c.finish_reason === 'string') acc.finish_reason = c.finish_reason;
        // 工具调用增量按 index 组装（name / arguments 递增拼接）
        const tcDeltas = delta.tool_calls as Array<{ index?: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }> | undefined;
        if (tcDeltas) {
          for (const tc of tcDeltas) {
            const tci = tc.index ?? 0;
            const cur = acc.toolCalls.get(tci) ?? { id: '', type: 'function', name: '', args: '' };
            if (tc.id) cur.id = tc.id;
            if (tc.type) cur.type = tc.type;
            if (tc.function?.name) cur.name += tc.function.name;
            if (tc.function?.arguments) cur.args += tc.function.arguments;
            acc.toolCalls.set(tci, cur);
          }
        }
      }
    }

    if (chunk.usage) usage = chunk.usage as Record<string, unknown>;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const data = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
    if (!data || data === '[DONE]') continue;
    try {
      applyChunk(JSON.parse(data));
    } catch {
      /* 忽略非 JSON 行 */
    }
  }

  if (Object.keys(merged).length === 0) return null;

  // 组装 choices：message 结构 + finish_reason
  const mergedChoices = Array.from(choicesAccum.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([idx, acc]) => {
      const message: Record<string, unknown> = {};
      if (acc.role) message.role = acc.role;
      if (acc.content) message.content = acc.content;
      if (acc.reasoningContent) message.reasoning_content = acc.reasoningContent;
      if (acc.toolCalls.size > 0) {
        message.tool_calls = Array.from(acc.toolCalls.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, tc]) => ({
            id: tc.id,
            type: tc.type,
            function: { name: tc.name, arguments: tc.args },
          }));
      }
      const choice: Record<string, unknown> = { index: idx, message };
      if (acc.finish_reason != null) choice.finish_reason = acc.finish_reason;
      return choice;
    });
  merged.choices = mergedChoices;
  if (usage) merged.usage = usage;

  return merged;
}

function parseRawResponse(rawBody: string | null): Record<string, unknown> | null {
  if (!rawBody) return null;
  try {
    return JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return assembleFullResponseJson(rawBody);
  }
}

function buildRawLog(rawLog: RawLogData): string {
  const req = rawLog.rawRequestBody ? prettyJson(rawLog.rawRequestBody) : null;
  const resp = rawLog.rawResponseBody ? prettyJson(rawLog.rawResponseBody) : null;
  return [
    rawLog.id != null ? `# Raw Log — message #${rawLog.id}` : '# Raw Log — context compression',
    rawLog.role ? `role: ${rawLog.role}` : '',
    req ? `\n## Request\n${req}` : '',
    resp ? `\n## Response\n${resp}` : '',
  ].join('\n');
}

// ============================================================
// 发言队列面板（群聊右侧）：按循环展示完整发言顺序历史 + 实时指示正在发言者
// ============================================================

export function TurnQueuePanel({
  session,
  participants,
}: {
  session: ChatSession;
  participants: ChatParticipant[];
}) {
  // ⚠️ 保持 hooks 无条件执行：本组件在 App 中始终挂载，切换会话（群聊 ⇄ 单人）
  // 时若 hooks 数量变化会触发 “Rendered fewer hooks than expected” 导致整页白屏。
  // 因此把模式判断放在所有 hooks 之后，仅用返回 JSX 与否控制渲染。
  const t = useT();
  const byId = useMemo(() => new Map(participants.map((p) => [p.participantId, p])), [participants]);
  const npcs = useStore((s) => s.npcs);
  const streamingSessionId = useStore((s) => s.streaming.sessionId);
  const sessionMessages = useStore((s) => (session.id != null ? (s.messages[session.id] ?? []) : []));
  // 订阅实时队列快照（每个回合推进 / 发言开始 / 玩家轮到都会更新）
  const live = useStore((s) => s.liveQueueBySession[session.id!]);
  const isStreamingThisSession = streamingSessionId === session.id;
  const playerId = useMemo(() => participants.find((p) => p.kind === 'PLAYER')?.participantId ?? -1, [participants]);
  const loopLabel = (live?.loopIndex ?? session.loopIndex) + 1;
  const currentLoopIndex = loopLabel - 1;
  // 正在发言者 = 剩余队列队首（live.queue[0]；随发言推进而变化）且正在流式生成
  const liveQueue = live?.queue ?? effectiveDisplayQueue(session, participants);
  const currentId = liveQueue.length > 0 ? parseInt(liveQueue[0], 10) : null;
  const current = currentId != null ? byId.get(currentId) : null;
  const isCurrentPlaying = current != null && current.kind === 'NPC' && isStreamingThisSession;
  const spokenByLoop = useMemo(() => {
    const map = new Map<number, string[]>();
    const list = [...sessionMessages]
      .filter((m) => m.loopIndex != null && (m.role === 'assistant' || m.role === 'user'))
      .sort((a, b) => a.timestamp - b.timestamp);
    for (const m of list) {
      const loop = m.loopIndex as number;
      const speakerId = m.role === 'user' ? playerId : m.speakerParticipantId;
      if (m.role === 'assistant' && !trimEdgeNewlines(m.content)) continue;
      if (speakerId == null) continue;
      const arr = map.get(loop) ?? [];
      const key = String(speakerId);
      if (arr[arr.length - 1] !== key) arr.push(key);
      map.set(loop, arr);
    }
    return map;
  }, [sessionMessages, playerId]);
  const currentSpoken = spokenByLoop.get(currentLoopIndex) ?? NO_SPEAKERS;
  const currentRemaining = useMemo(() => {
    const rem = [...liveQueue];
    if (isCurrentPlaying && currentSpoken.length > 0 && rem.length > 0 && rem[0] === currentSpoken[currentSpoken.length - 1]) {
      rem.shift();
    }
    return rem;
  }, [liveQueue, currentSpoken, isCurrentPlaying]);
  const currentDisplay = useMemo(
    () => [...currentSpoken, ...currentRemaining],
    [currentSpoken, currentRemaining]
  );
  const currentSpeakingIndex = useMemo(() => {
    if (!isCurrentPlaying || currentId == null) return null;
    const cid = String(currentId);
    if (currentSpoken.length > 0 && currentSpoken[currentSpoken.length - 1] === cid) return currentSpoken.length - 1;
    return currentSpoken.length;
  }, [isCurrentPlaying, currentId, currentSpoken]);
  const currentWaitingIndex = useMemo(() => {
    if (isCurrentPlaying || currentId == null) return null;
    return currentSpoken.length;
  }, [isCurrentPlaying, currentId, currentSpoken]);
  // 展示历史：当前循环显示“已发言 + 剩余队列”；已结束循环显示“真实已发言顺序”
  const loops = useMemo(() => {
    if (live) {
      const loopIndices = [
        ...Array.from(spokenByLoop.keys()),
        ...live.history.map((_, i) => i),
        currentLoopIndex,
      ];
      const maxLoop = Math.max(0, ...loopIndices);
      const out: string[][] = [];
      for (let i = 0; i <= maxLoop; i++) {
        if (i === currentLoopIndex) {
          out.push(currentDisplay.length > 0 ? currentDisplay : (live.history[i] ?? []));
          continue;
        }
        const spoken = spokenByLoop.get(i) ?? [];
        if (spoken.length > 0) {
          out.push(spoken);
          continue;
        }
        out.push(live.history[i] ?? []);
      }
      return out;
    }
    const fallback = effectiveDisplayQueue(session, participants);
    return [fallback];
  }, [live, spokenByLoop, currentLoopIndex, currentDisplay, session, participants]);

  // ---- 联动滚动：注册队列滚动容器，双向驱动由 linkedScroll 协调 ----
  const bodyRef = useRef<HTMLDivElement>(null);
  // 注册容器（registerQueueEl 内部重置抑制标志），body 只做注册，不含自驱动滚动
  const isGroup = session.mode === 'GROUP';
  useEffect(() => {
    // 仅群聊时注册队列滚动容器，避免非群聊下误注册/联动
    if (!isGroup) return;
    registerQueueEl(bodyRef.current);
    return () => registerQueueEl(null); // 卸载时解除引用
  }, [isGroup]);
  // 新循环加入（轮数变化）→ 队列自动滚到当前循环（底部对齐，整组可见）
  const loopsLen = loops.length;
  useEffect(() => {
    // 非群聊下不触发联动滚动
    if (!isGroup) return;
    if (loopsLen > 0) scrollQueueToLoop(loopLabel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loopsLen, isGroup]);

  // 非群聊：不渲染发言队列（hooks 已无条件执行，只在这里返回空）
  if (!isGroup) return null;

  const handleQueueItemClick = (loopNum: number, speakerKey: string | null) => {
    scrollChatTo(loopNum - 1, speakerKey);
  };

  const renderLoop = (loopQueue: string[], loopNum: number) => {
    const isCurrent = loopNum === loopLabel;
    return (
      <div
        className="turn-queue-loop-group"
        key={loopNum}
        data-loop={loopNum - 1}
      >
        <div className="turn-queue-loop-head">
          <span>{t('chat.loop', { n: loopNum })}</span>
          {isCurrent && <span className="turn-queue-loop-cur">{t('chat.current')}</span>}
        </div>
        <ul className="turn-queue-list">
          {loopQueue.map((id, i) => {
            const p = byId.get(parseInt(id, 10));
            if (!p) return null;
            const isPlayer = p.kind === 'PLAYER';
            const npc = p.npcId ? npcs.find((n) => n.id === p.npcId) : undefined;
            const hue = npc?.avatarColorOrdinal ?? 0;
            const avatarUrl = npc?.avatarDataUrl ?? null;
            // 正在发言：仅当前循环中该角色 = 剩余队首（含思考阶段）
            const isSpeaking = isCurrent && currentSpeakingIndex != null && i === currentSpeakingIndex;
            // 轮到玩家（且未在发言中）：队列首部 = 玩家 → 等待你
            const isWaitingPlayer =
              isCurrent &&
              !isSpeaking &&
              isPlayer &&
              currentWaitingIndex != null &&
              i === currentWaitingIndex &&
              currentId != null &&
              id === String(currentId);
            return (
              <li
                key={`${loopNum}-${id}-${i}`}
                className={`turn-queue-item ${isSpeaking ? 'active playing' : ''} ${isWaitingPlayer ? 'waiting-user' : ''}`}
                onClick={() => handleQueueItemClick(loopNum, isPlayer ? 'player' : id)}
                title={isPlayer ? t('chat.queueLocateSelf') : t('chat.queueLocateNpc', { name: speakerLabel(p) })}
              >
                <span className="turn-queue-idx">{i + 1}</span>
                <Avatar name={speakerLabel(p)} colorOrdinal={hue} imageUrl={avatarUrl} size="xs" />
                <span className="turn-queue-name">{speakerLabel(p)}</span>
                {isPlayer && <span className="turn-queue-seat">{t('common.you')}</span>}
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  return (
    <div className="turn-queue">
      <div className="turn-queue-head">
        <span>{t('chat.queueTitle')}</span>
        <span className="turn-queue-loop">{t('chat.queueLoops', { n: loops.length })}</span>
      </div>
      <div
        className="turn-queue-body"
        ref={bodyRef}
        onPointerDown={onQueueScrollIntent}
        onTouchStart={onQueueScrollIntent}
        onWheel={onQueueScrollIntent}
        onScroll={onQueueScroll}
      >
        {loops.map((loopQueue, idx) => renderLoop(loopQueue, idx + 1))}
      </div>
      <div className="turn-queue-foot">
        <span>{(live?.turnOrderMode ?? session.turnOrderMode) === 'RANDOM' ? t('chat.queueRandom') : t('chat.queueFixed')}</span>
      </div>
    </div>
  );
}

export default ChatView;
