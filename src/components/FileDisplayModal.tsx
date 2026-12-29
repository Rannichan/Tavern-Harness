import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon, Markdown } from './shared';
import type { DisplayFileRef } from '../types/models';
import { useStore, type ActiveDisplay } from '../store/store';
import { activeDisplayIdentity } from '../core/displayIdentity';
import {
  createDisplayInstanceId,
  getDisplaySubmitRequestId,
  parseDisplaySubmitRequest,
  postDisplaySubmitResult,
  shouldReloadHtmlPreview,
} from '../core/displaySubmission';
import { prepareDisplayImages } from '../core/displayImageAttachment';
import { useT } from '../core/i18n';
import { highlightCode } from '../core/markdown';
import { readWorkspaceFileText } from '../core/tools/generatedToolExecutor';
import { applySessionWorkspace } from '../core/tools/toolExecutor';
import { fixedViewportBounds, isMobileViewport } from '../core/viewport';

// ============================================================
// 文件展示弹窗（file_display 内置工具）
//  - html : 在隔离 iframe（sandbox）中渲染，可运行动画/交互脚本
//  - text : 按扩展名智能渲染：markdown → MD 渲染（含代码高亮与公式），
//           代码文件 → 等宽字体 + 语法高亮，纯文本 → 原样展示
// ============================================================

const CODE_EXTS = new Set([
  'js', 'ts', 'tsx', 'jsx', 'mjs', 'cjs', 'mts', 'cts',
  'py', 'java', 'kt', 'kts', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'go', 'rs', 'rb',
  'php', 'swift', 'scala', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
  'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env',
  'css', 'scss', 'less', 'sql', 'graphql', 'xml', 'vue', 'svelte',
  'lua', 'pl', 'r', 'dart', 'ex', 'exs', 'erl', 'hs', 'clj', 'ml',
]);
// .txt 是纯文本原样展示；markdown 才走 MD 渲染
const MD_EXTS = new Set(['md', 'markdown', 'mdx']);
const PIP_EDGE_GAP = 12;
const PIP_MIN_WIDTH = 280;
const PIP_MIN_HEIGHT = 180;
const PIP_RECT_STORAGE_KEY = 'tav-file-display-pip-rect';
const LEGACY_PIP_RECTS_STORAGE_KEY = 'tav-file-display-pip-rects';
const PREVIEW_ZOOMS_STORAGE_KEY = 'tav-file-display-preview-zooms';
const PIP_REFRESH_INTERVAL = 1000;

type PreviewZoomKind = 'html' | 'image';

interface PipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clampPipRect(rect: PipRect): PipRect {
  // 用 visualViewport 边界（而不是 innerWidth/innerHeight）：Edge Android 的
  // 底部工具栏不在布局视口里，PiP 落到底部时会被工具栏盖住。
  const bounds = fixedViewportBounds();
  const minX = bounds.left + PIP_EDGE_GAP;
  const minY = bounds.top + PIP_EDGE_GAP;
  const maxWidth = Math.max(0, bounds.right - minX - PIP_EDGE_GAP);
  const maxHeight = Math.max(0, bounds.bottom - minY - PIP_EDGE_GAP);
  const minWidth = Math.min(PIP_MIN_WIDTH, maxWidth);
  const minHeight = Math.min(PIP_MIN_HEIGHT, maxHeight);
  const width = Math.min(maxWidth, Math.max(minWidth, rect.width));
  const height = Math.min(maxHeight, Math.max(minHeight, rect.height));
  return {
    x: Math.min(Math.max(minX, rect.x), Math.max(minX, bounds.right - width - PIP_EDGE_GAP)),
    y: Math.min(Math.max(minY, rect.y), Math.max(minY, bounds.bottom - height - PIP_EDGE_GAP)),
    width,
    height,
  };
}

function createPipRect(): PipRect {
  const bounds = fixedViewportBounds();
  const availableWidth = Math.max(0, bounds.right - bounds.left - PIP_EDGE_GAP * 2);
  const availableHeight = Math.max(0, bounds.bottom - bounds.top - PIP_EDGE_GAP * 2);
  const isMobile = isMobileViewport();
  const width = Math.min(isMobile ? PIP_MIN_WIDTH : 440, availableWidth);
  const height = Math.min(isMobile ? PIP_MIN_HEIGHT : 380, availableHeight);
  return clampPipRect({
    x: bounds.left + PIP_EDGE_GAP,
    y: bounds.top + PIP_EDGE_GAP,
    width,
    height,
  });
}

function isPipRect(value: unknown): value is PipRect {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rect = value as Partial<PipRect>;
  return [rect.x, rect.y, rect.width, rect.height]
    .every((part) => typeof part === 'number' && Number.isFinite(part));
}

function restorePipRect(): PipRect | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PIP_RECT_STORAGE_KEY) || 'null');
    if (isPipRect(saved)) return saved;

    // 从旧版“每个文件记忆一个窗口”迁移已有窗口位置。
    const legacy: unknown = JSON.parse(localStorage.getItem(LEGACY_PIP_RECTS_STORAGE_KEY) || '{}');
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) return null;
    const rect = Object.values(legacy).find(isPipRect);
    if (!rect) return null;
    persistPipRect(rect);
    return rect;
  } catch {
    return null;
  }
}

function persistPipRect(rect: PipRect) {
  try {
    localStorage.setItem(PIP_RECT_STORAGE_KEY, JSON.stringify(rect));
  } catch {
    // 私密模式或禁用存储时，画中画仍可正常使用。
  }
}

function previewZoomKey(kind: PreviewZoomKind, key: string) {
  return `${kind}:${key}`;
}

function readPreviewZooms(): Record<string, number> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PREVIEW_ZOOMS_STORAGE_KEY) || '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    return Object.fromEntries(
      Object.entries(saved).filter((entry): entry is [string, number] =>
        typeof entry[1] === 'number' && Number.isFinite(entry[1]),
      ),
    );
  } catch {
    return {};
  }
}

function restorePreviewZoom(kind: PreviewZoomKind, key: string, fallback: number, legacyPath?: string) {
  const zooms = readPreviewZooms();
  return zooms[previewZoomKey(kind, key)]
    ?? (legacyPath ? zooms[previewZoomKey(kind, legacyPath)] : undefined)
    ?? fallback;
}

function persistPreviewZoom(kind: PreviewZoomKind, path: string, zoom: number) {
  try {
    const zooms = readPreviewZooms();
    zooms[previewZoomKey(kind, path)] = zoom;
    localStorage.setItem(PREVIEW_ZOOMS_STORAGE_KEY, JSON.stringify(zooms));
  } catch {
    // 私密模式或禁用存储时，预览仍可正常使用。
  }
}

function extensionOf(path: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(path);
  return m ? m[1].toLowerCase() : '';
}

function basenameOf(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

function previewUrl(path: string, workspaceDir: string): string {
  return `/api-v2/preview/${encodeURIComponent(workspaceDir)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

function displayKey(display: ActiveDisplay) {
  return activeDisplayIdentity(display);
}

export function FileDisplayModal() {
  const t = useT();
  const displays = useStore((s) => s.activeDisplays);
  const focusActiveDisplay = useStore((s) => s.focusActiveDisplay);
  const closeActiveDisplay = useStore((s) => s.closeActiveDisplay);
  const [pipRect, setPipRect] = useState<PipRect>(() => restorePipRect() ?? createPipRect());
  const activeIdentity = displays.length ? activeDisplayIdentity(displays[displays.length - 1]) : null;
  const tabOrderRef = useRef<string[]>([]);
  const identities = displays.map(displayKey);
  tabOrderRef.current = [
    ...tabOrderRef.current.filter((key) => identities.includes(key)),
    ...identities.filter((key) => !tabOrderRef.current.includes(key)),
  ];
  const tabs = [...displays].sort((a, b) =>
    tabOrderRef.current.indexOf(displayKey(a)) - tabOrderRef.current.indexOf(displayKey(b)),
  );
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabsRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeIdentity]);
  const pipGestureRef = useRef<
    | { type: 'move'; pointerX: number; pointerY: number; startX: number; startY: number }
    | {
      type: 'resize';
      edge: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
      pointerX: number;
      pointerY: number;
      startX: number;
      startY: number;
      startWidth: number;
      startHeight: number;
    }
    | null
  >(null);
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const gesture = pipGestureRef.current;
      if (!gesture) return;
      if (e.buttons === 0) {
        pipGestureRef.current = null;
        return;
      }
      // 与 createPipRect 使用同一套视觉视口边界，避免拖到 Edge Android
      // 底部工具栏下面（innerHeight 包含被工具栏覆盖的区域）。
      const bounds = fixedViewportBounds();
      if (gesture.type === 'move') {
        setPipRect((rect) => {
          const minX = bounds.left + PIP_EDGE_GAP;
          const maxX = Math.max(minX, bounds.right - rect.width - PIP_EDGE_GAP);
          const minY = bounds.top + PIP_EDGE_GAP;
          const maxY = Math.max(minY, bounds.bottom - rect.height - PIP_EDGE_GAP);
          return {
            ...rect,
            x: Math.min(maxX, Math.max(minX, gesture.startX + e.clientX - gesture.pointerX)),
            y: Math.min(maxY, Math.max(minY, gesture.startY + e.clientY - gesture.pointerY)),
          };
        });
        return;
      }
      setPipRect(() => {
        const minX = bounds.left + PIP_EDGE_GAP;
        const maxX = bounds.right - PIP_EDGE_GAP;
        const minY = bounds.top + PIP_EDGE_GAP;
        const maxY = bounds.bottom - PIP_EDGE_GAP;
        const minWidth = Math.min(PIP_MIN_WIDTH, maxX - minX);
        const minHeight = Math.min(PIP_MIN_HEIGHT, maxY - minY);
        const deltaX = e.clientX - gesture.pointerX;
        const deltaY = e.clientY - gesture.pointerY;
        let x = gesture.startX;
        let y = gesture.startY;
        let width = gesture.startWidth;
        let height = gesture.startHeight;

        if (gesture.edge.endsWith('left')) {
          x = Math.min(gesture.startX + gesture.startWidth - minWidth, Math.max(minX, gesture.startX + deltaX));
          width = gesture.startX + gesture.startWidth - x;
        } else {
          width = Math.max(minWidth, Math.min(maxX - gesture.startX, gesture.startWidth + deltaX));
        }
        if (gesture.edge.startsWith('top')) {
          y = Math.min(gesture.startY + gesture.startHeight - minHeight, Math.max(minY, gesture.startY + deltaY));
          height = gesture.startY + gesture.startHeight - y;
        } else {
          height = Math.max(minHeight, Math.min(maxY - gesture.startY, gesture.startHeight + deltaY));
        }
        return { x, y, width, height };
      });
    };
    const stopGesture = () => (pipGestureRef.current = null);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopGesture);
    window.addEventListener('pointercancel', stopGesture);
    window.addEventListener('blur', stopGesture);
    return () => {
      pipGestureRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopGesture);
      window.removeEventListener('pointercancel', stopGesture);
      window.removeEventListener('blur', stopGesture);
    };
  }, []);

  const startMove = (e: ReactPointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    pipGestureRef.current = {
      type: 'move',
      pointerX: e.clientX,
      pointerY: e.clientY,
      startX: pipRect.x,
      startY: pipRect.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  const startResize = (edge: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right') => (e: ReactPointerEvent<HTMLButtonElement>) => {
    pipGestureRef.current = {
      type: 'resize',
      edge,
      pointerX: e.clientX,
      pointerY: e.clientY,
      startX: pipRect.x,
      startY: pipRect.y,
      startWidth: pipRect.width,
      startHeight: pipRect.height,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  useEffect(() => {
    if (displays.length) persistPipRect(pipRect);
  }, [pipRect, displays.length]);

  if (!displays.length) return null;
  return createPortal(
    <div
      className="display-pip card"
      style={{ left: pipRect.x, top: pipRect.y, width: pipRect.width, height: pipRect.height }}
    >
      <div
        ref={tabsRef}
        className="display-tabs" role="tablist" aria-label={t('display.view')}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('.display-tab')) return;
          pipGestureRef.current = { type: 'move', pointerX: e.clientX, pointerY: e.clientY, startX: pipRect.x, startY: pipRect.y };
          e.currentTarget.setPointerCapture(e.pointerId);
          e.preventDefault();
        }}
        onLostPointerCapture={() => (pipGestureRef.current = null)}
      >
        {tabs.map((display) => {
          const tabTitle = display.title?.trim() || basenameOf(display.path);
          const selected = activeDisplayIdentity(display) === activeIdentity;
          return (
            <div
              key={displayKey(display)}
              className={`display-tab ${selected ? 'active' : ''}`}
              title={tabTitle}
              aria-selected={selected}
              role="tab"
            >
              <button className="display-tab-select" onClick={() => focusActiveDisplay(display)}>
                <Icon name="file" size={13} />
                <span>{tabTitle}</span>
              </button>
              <button
                className="display-tab-close"
                title={t('common.close')}
                aria-label={t('common.close')}
                onClick={() => closeActiveDisplay(display)}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          );
        })}
      </div>
      {tabs.map((display) => (
        <FileDisplayWindow
          key={displayKey(display)}
          active={display}
          visible={activeDisplayIdentity(display) === activeIdentity}
          onMove={startMove}
          onStopMove={() => (pipGestureRef.current = null)}
        />
      ))}
      {(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const).map((edge) => (
        <button
          key={edge}
          className={`display-pip-resize display-pip-resize-${edge}`}
          title={t('display.resizePictureInPicture')}
          aria-label={t('display.resizePictureInPicture')}
          onPointerDown={startResize(edge)}
          onLostPointerCapture={() => (pipGestureRef.current = null)}
        />
      ))}
    </div>,
    document.body,
  );
}

function FileDisplayWindow({
  active,
  visible,
  onMove,
  onStopMove,
}: {
  active: ActiveDisplay;
  visible: boolean;
  onMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onStopMove: () => void;
}) {
  const t = useT();
  const closeActiveDisplay = useStore((s) => s.closeActiveDisplay);
  const submitDisplayMessage = useStore((s) => s.submitDisplayMessage);
  const [content, setContent] = useState<string | null>(null);
  const [workspaceDir, setWorkspaceDir] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [htmlZoom, setHtmlZoom] = useState(1);
  const [imageZoom, setImageZoom] = useState(1);
  const [htmlReady, setHtmlReady] = useState(false);
  const [imageReady, setImageReady] = useState(false);
  const [imageLoadVersion, setImageLoadVersion] = useState(0);
  const [imageLayout, setImageLayout] = useState<{
    width: number;
    height: number;
    overflowX: boolean;
    overflowY: boolean;
  } | null>(null);
  const [htmlPreviewVersion, setHtmlPreviewVersion] = useState(0);
  const [pendingHtmlPreviewVersion, setPendingHtmlPreviewVersion] = useState<number | null>(null);
  const [textWrap, setTextWrap] = useState(true);
  const activeIdentity = activeDisplayIdentity(active);
  const contentRef = useRef<string | null>(null);
  const instanceIdRef = useRef(active.instanceId);
  const htmlPreviewVersionRef = useRef(0);
  const pendingHtmlPreviewVersionRef = useRef<number | null>(null);
  const htmlReloadTimerRef = useRef<number | null>(null);
  const imageViewportRef = useRef<HTMLDivElement | null>(null);
  const htmlIframeRef = useRef<HTMLIFrameElement | null>(null);
  const submissionPendingRef = useRef(false);

  const queueHtmlPreviewReload = () => {
    if (htmlReloadTimerRef.current !== null) window.clearTimeout(htmlReloadTimerRef.current);
    htmlReloadTimerRef.current = window.setTimeout(() => {
      htmlReloadTimerRef.current = null;
      const version = htmlPreviewVersionRef.current + 1;
      htmlPreviewVersionRef.current = version;
      pendingHtmlPreviewVersionRef.current = version;
      setPendingHtmlPreviewVersion(version);
    }, 150);
  };

  const handleHtmlFrameLoad = (version: number, pending: boolean) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (pending) {
        if (pendingHtmlPreviewVersionRef.current !== version) return;
        pendingHtmlPreviewVersionRef.current = null;
        setHtmlPreviewVersion(version);
        setPendingHtmlPreviewVersion(null);
      }
      setHtmlReady(true);
    }));
  };
  useLayoutEffect(() => {
    instanceIdRef.current = active.instanceId;
    setLoadState('loading');
    setWorkspaceDir(null);
    contentRef.current = null;
    setContent(null);
    setTextWrap(true);
    setHtmlZoom(active.kind === 'html' ? restorePreviewZoom('html', activeIdentity, 1, active.path) : 1);
    setImageZoom(active.kind === 'image' ? restorePreviewZoom('image', activeIdentity, 1, active.path) : 1);
    setHtmlReady(false);
    htmlPreviewVersionRef.current = 0;
    pendingHtmlPreviewVersionRef.current = null;
    setHtmlPreviewVersion(0);
    setPendingHtmlPreviewVersion(null);
    if (htmlReloadTimerRef.current !== null) {
      window.clearTimeout(htmlReloadTimerRef.current);
      htmlReloadTimerRef.current = null;
    }
    setImageReady(false);
    setImageLoadVersion(0);
    setImageLayout(null);
    // active.instanceId 只用于同一内容重新展示时的 iframe 后台重载（见下一个 effect）；
    // 这里按内容身份重置，避免重复展示同一内容时清空当前画面。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdentity, active.kind, active.path]);

  useEffect(() => {
    const previousInstanceId = instanceIdRef.current;
    instanceIdRef.current = active.instanceId;
    // 重复展示同一 HTML 时在后台加载新 iframe，保留当前画面直到新页面完成首次绘制。
    if (shouldReloadHtmlPreview(active.kind, previousInstanceId, active.instanceId)) {
      queueHtmlPreviewReload();
    }
  }, [active.kind, active.instanceId]);

  useEffect(() => () => {
    if (htmlReloadTimerRef.current !== null) window.clearTimeout(htmlReloadTimerRef.current);
  }, []);

  useLayoutEffect(() => {
    if (active.kind !== 'image' || loadState !== 'ok' || !workspaceDir) return;
    const viewport = imageViewportRef.current;
    const image = viewport?.querySelector('img');
    if (!viewport || !image || !image.complete) return;

    const updateImageViewport = () => {
      const naturalWidth = image.naturalWidth;
      const naturalHeight = image.naturalHeight;
      if (!naturalWidth || !naturalHeight) return;

      const fitScale = Math.min(1, viewport.clientWidth / naturalWidth, viewport.clientHeight / naturalHeight);
      const width = naturalWidth * fitScale * imageZoom;
      const height = naturalHeight * fitScale * imageZoom;
      const nextLayout = {
        width,
        height,
        overflowX: width > viewport.clientWidth,
        overflowY: height > viewport.clientHeight,
      };
      setImageLayout((current) => current
        && current.width === nextLayout.width
        && current.height === nextLayout.height
        && current.overflowX === nextLayout.overflowX
        && current.overflowY === nextLayout.overflowY
        ? current
        : nextLayout);
      requestAnimationFrame(() => {
        viewport.scrollLeft = Math.max(0, (width - viewport.clientWidth) / 2);
        viewport.scrollTop = Math.max(0, (height - viewport.clientHeight) / 2);
        setImageReady(true);
      });
    };

    updateImageViewport();
    const resizeObserver = new ResizeObserver(updateImageViewport);
    resizeObserver.observe(viewport);
    resizeObserver.observe(image);
    return () => resizeObserver.disconnect();
  }, [active, imageLoadVersion, imageZoom, loadState, workspaceDir]);

  useEffect(() => {
    if (active.kind !== 'html') return;
    const handleMessage = (event: MessageEvent) => {
      const targetWindow = htmlIframeRef.current?.contentWindow ?? null;
      if (!targetWindow || event.source !== targetWindow) return;
      const request = parseDisplaySubmitRequest(event.data);
      if (!request) {
        const requestId = getDisplaySubmitRequestId(event.data);
        if (requestId) postDisplaySubmitResult(targetWindow, false, requestId);
        return;
      }
      const currentDisplay = useStore.getState().activeDisplays.find((display) => display.instanceId === active.instanceId);
      const sessionId = active.sessionId;
      if (
        submissionPendingRef.current
        || sessionId == null
        || !currentDisplay
        || currentDisplay.submissionAccess !== 'available'
      ) {
        postDisplaySubmitResult(targetWindow, false, request.requestId);
        return;
      }

      submissionPendingRef.current = true;
      void (async () => {
        let accepted = false;
        try {
          const prepared = await prepareDisplayImages(request.images ?? []);
          if (prepared.ok) {
            accepted = await submitDisplayMessage(
              sessionId,
              active.instanceId,
              request.message,
              prepared.images.map((image) => image.dataUrl),
              prepared.images.map((image) => image.name),
            );
          }
          postDisplaySubmitResult(htmlIframeRef.current?.contentWindow ?? null, accepted, request.requestId);
          if (accepted && active.postSubmitBehavior === 'close') closeActiveDisplay(active);
        } catch {
          postDisplaySubmitResult(htmlIframeRef.current?.contentWindow ?? null, false, request.requestId);
        } finally {
          submissionPendingRef.current = false;
        }
      })();
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [active, closeActiveDisplay, submitDisplayMessage]);

  useEffect(() => {
    if (active.kind === 'unsupported') return;
    let cancelled = false;
    let reading = false;
    const refresh = async () => {
      if (reading) return;
      reading = true;
      try {
        if (active.sessionId == null) throw new Error('缺少会话工作目录');
        const workspaceDir = await applySessionWorkspace(active.sessionId);
        const text = await readWorkspaceFileText(active.path, workspaceDir);
        if (cancelled || text === null) return;
        setWorkspaceDir(workspaceDir);
        if (contentRef.current !== text) {
          contentRef.current = text;
          setContent(text);
          if (active.kind === 'html') queueHtmlPreviewReload();
        }
        setLoadState('ok');
      } finally {
        reading = false;
      }
    };
    const timer = window.setInterval(() => void refresh(), PIP_REFRESH_INTERVAL);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active.kind, active.path, active.sessionId]);

  useEffect(() => {
    if (active.kind === 'unsupported') return;
    let cancelled = false;
    // 按产生该展示的会话设置工作目录：普通弹窗（active.sessionId = 当前会话）读当前会话工作区；
    // 回看历史消息（sessionId 持久化）读该会话自己的工作区
    const read = async () => {
      try {
        if (active.sessionId == null) throw new Error('缺少会话工作目录');
        const workspaceDir = await applySessionWorkspace(active.sessionId);
        const text = await readWorkspaceFileText(active.path, workspaceDir);
        if (cancelled) return;
        setWorkspaceDir(workspaceDir);
        if (text === null) {
          setLoadState('error');
          return;
        }
        contentRef.current = text;
        setContent(text);
        setLoadState('ok');
      } catch {
        if (cancelled) return;
        setLoadState('error');
      }
    };
    void read();
    return () => {
      cancelled = true;
    };
  }, [active.kind, active.path, active.sessionId, active.instanceId]);

  const title = active.title?.trim() || basenameOf(active.path);
  const ext = extensionOf(active.path);

  const openHtmlInNewPage = () => {
    if (!workspaceDir) return;
    window.open(previewUrl(active.path, workspaceDir), '_blank', 'noopener,noreferrer');
  };

  const updateHtmlZoom = (update: (zoom: number) => number) => {
    setHtmlZoom((zoom) => {
      const nextZoom = update(zoom);
      persistPreviewZoom('html', activeIdentity, nextZoom);
      return nextZoom;
    });
  };
  const htmlZoomIn = () => updateHtmlZoom((z) => Math.min(2, +(z + 0.1).toFixed(1)));
  const htmlZoomOut = () => updateHtmlZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(1)));
  const resetHtmlZoom = () => updateHtmlZoom(() => 1);
  const updateImageZoom = (update: (zoom: number) => number) => {
    setImageZoom((zoom) => {
      const nextZoom = update(zoom);
      persistPreviewZoom('image', activeIdentity, nextZoom);
      return nextZoom;
    });
  };
  const imageZoomIn = () => updateImageZoom((z) => Math.min(3, +(z + 0.1).toFixed(1)));
  const imageZoomOut = () => updateImageZoom((z) => Math.max(0.2, +(z - 0.1).toFixed(1)));
  const resetImageZoom = () => updateImageZoom(() => 1);

  const renderBody = () => {
    if (active.kind === 'unsupported') {
      return <div className="display-error">{t('display.unsupportedFileType')}</div>;
    }
    if (loadState === 'loading') {
      return (
        <div className="display-loading" role="status" aria-label={t('display.loading')}>
          <span className="spinner" style={{ width: 22, height: 22 }} aria-hidden="true" />
        </div>
      );
    }
    if (loadState === 'error' || content === null) {
      return <div className="display-error">{t('display.fileError', { path: active.path })}</div>;
    }

    if (active.kind === 'image') {
      if (!workspaceDir) return <div className="display-error">{t('display.fileError', { path: active.path })}</div>;
      return (
        <div className="display-image-wrap">
          <div
            ref={imageViewportRef}
            className="display-image-viewport">
            <div
              className={`display-preview-loading ${imageReady ? 'hidden' : ''}`}
              role="status"
              aria-label={t('display.loading')}
            >
              <span className="spinner" style={{ width: 22, height: 22 }} aria-hidden="true" />
            </div>
            <div
              className="display-image-scroll-viewport"
              style={{
                overflowX: imageLayout?.overflowX ? 'auto' : 'hidden',
                overflowY: imageLayout?.overflowY ? 'auto' : 'hidden',
              }}
            >
              <div
                className="display-image-scroll-area"
                style={imageLayout ? { width: imageLayout.width, height: imageLayout.height } : undefined}
              >
                <img
                  className={`display-image ${imageReady ? 'ready' : ''}`}
                  src={previewUrl(active.path, workspaceDir)}
                  alt={title}
                  style={imageLayout
                    ? { width: imageLayout.width, height: imageLayout.height }
                    : undefined}
                  onLoad={(event) => {
                    setImageReady(false);
                    const image = event.currentTarget;
                    void image.decode().catch(() => undefined).finally(() => {
                      setImageLoadVersion((version) => version + 1);
                    });
                  }}
                />
              </div>
            </div>
          </div>
          <div className="display-html-note display-image-note"><span /></div>
        </div>
      );
    }

    if (active.kind === 'html') {
      if (!workspaceDir) return <div className="display-error">{t('display.fileError', { path: active.path })}</div>;
      return (
        <div className="display-html-wrap">
          <div className="display-html-viewport">
            <div
              className={`display-preview-loading ${htmlReady ? 'hidden' : ''}`}
              role="status"
              aria-label={t('display.loading')}
            >
              <span className="spinner" style={{ width: 22, height: 22 }} aria-hidden="true" />
            </div>
            {[htmlPreviewVersion, pendingHtmlPreviewVersion]
              .filter((version): version is number => version !== null)
              .map((version) => {
                const pending = version === pendingHtmlPreviewVersion;
                return (
                  <iframe
                    key={version}
                    ref={pending ? undefined : htmlIframeRef}
                    className={`display-iframe ${pending ? 'display-iframe-pending' : 'display-iframe-current'} ${!pending && htmlReady ? 'ready' : ''}`}
                    sandbox="allow-scripts allow-pointer-lock"
                    title={title}
                    src={`${previewUrl(active.path, workspaceDir)}?v=${version}`}
                    onLoad={() => handleHtmlFrameLoad(version, pending)}
                    style={{
                      width: `calc(${100 / htmlZoom}% + ${2 / htmlZoom}px)`,
                      height: `calc(${100 / htmlZoom}% + ${2 / htmlZoom}px)`,
                      transform: `scale(${htmlZoom})`,
                    }}
                  />
                );
              })}
          </div>
          <div className="display-html-note"><span>{t('display.htmlSandboxNote')}</span></div>
        </div>
      );
    }

    // text：按扩展名智能渲染
    if (MD_EXTS.has(ext)) {
      return (
        <div className="display-md-scroll">
          <div className="md">
            <Markdown text={content} />
          </div>
        </div>
      );
    }
    if (CODE_EXTS.has(ext)) {
      const lang = ext === 'tsx' || ext === 'jsx' || ext === 'ts' || ext === 'js' || ext === 'mjs' || ext === 'cjs' || ext === 'mts' ? 'tsx' : ext;
      return (
        <div className="display-code-scroll">
          <pre className={`display-code mono ${textWrap ? 'wrapped' : ''}`}>
            <code dangerouslySetInnerHTML={{ __html: highlightCode(content, lang) }} />
          </pre>
        </div>
      );
    }
    // 纯文本（含未知扩展名）
    return (
      <div className="display-plain-scroll">
        <pre className={`display-plain mono ${textWrap ? 'wrapped' : ''}`}>{content}</pre>
      </div>
    );
  };

  const preview = (
    <>
      <div
        className="modal-head display-modal-head"
        onPointerDown={onMove}
        onLostPointerCapture={onStopMove}
      >
        <span className="display-modal-title">
          <span className="display-title-text">{title}</span>
        </span>
        <div className="display-head-actions">
          {active.kind === 'text' && !MD_EXTS.has(ext) && loadState === 'ok' && (
            <button
              className={`icon-btn ${textWrap ? 'active' : ''}`}
              title={t(textWrap ? 'display.disableWrap' : 'display.enableWrap')}
              aria-label={t(textWrap ? 'display.disableWrap' : 'display.enableWrap')}
              aria-pressed={textWrap}
              onClick={() => setTextWrap((wrapped) => !wrapped)}
            >
              <Icon name="text-wrap" size={17} />
            </button>
          )}
          {active.kind === 'image' && loadState === 'ok' && (
            <span className="display-html-zoom-group">
              <button className="icon-btn" title={t('display.htmlZoomOut')} onClick={imageZoomOut}><Icon name="zoom-out" size={15} /></button>
              <button className="icon-btn" title={t('display.resetHtmlZoom')} onClick={resetImageZoom}>{Math.round(imageZoom * 100)}%</button>
              <button className="icon-btn" title={t('display.htmlZoomIn')} onClick={imageZoomIn}><Icon name="zoom-in" size={15} /></button>
            </span>
          )}
          {active.kind === 'html' && loadState === 'ok' && (
            <span className="display-html-zoom-group">
              <button className="icon-btn" title={t('display.htmlZoomOut')} onClick={htmlZoomOut}><Icon name="zoom-out" size={15} /></button>
              <button className="icon-btn" title={t('display.resetHtmlZoom')} onClick={resetHtmlZoom}>{Math.round(htmlZoom * 100)}%</button>
              <button className="icon-btn" title={t('display.htmlZoomIn')} onClick={htmlZoomIn}><Icon name="zoom-in" size={15} /></button>
            </span>
          )}
          {active.kind === 'html' && loadState === 'ok' && workspaceDir && (
            <button
              className="icon-btn"
              title={t('display.openHtmlInNewPage')}
              aria-label={t('display.openHtmlInNewPage')}
              onClick={openHtmlInNewPage}
            >
              <Icon name="open-in-new" size={17} />
            </button>
          )}
        </div>
      </div>
      <div className={`modal-body display-modal-body ${loadState === 'loading' ? '' : 'display-content-ready'}`}>
        {renderBody()}
      </div>
    </>
  );

  return (
    <div className="display-tab-panel" hidden={!visible} role="tabpanel">
      {preview}
    </div>
  );
}

/** 解析消息上持久化的展示引用（displayRef JSON） */
export function parseStoredDisplayRef(json: string | null): DisplayFileRef | null {
  if (!json) return null;
  try {
    const obj = JSON.parse(json) as Partial<DisplayFileRef>;
    if (!obj || typeof obj.path !== 'string' || !['text', 'html', 'image', 'unsupported'].includes(obj.kind ?? '')) return null;
    return {
      path: obj.path,
      kind: obj.kind as DisplayFileRef['kind'],
      title: obj.title,
      sessionId: typeof obj.sessionId === 'number' ? obj.sessionId : null,
      postSubmitBehavior: obj.kind === 'html' && obj.postSubmitBehavior === 'close' ? 'close' : 'keep-open',
    };
  } catch {
    return null;
  }
}

/** 工具结果消息上的「查看」按钮：随时重开已展示过的文件 */
export function FileDisplayViewButton({ displayRef }: { displayRef: string | null }) {
  const t = useT();
  const setActiveDisplay = useStore((s) => s.setActiveDisplay);
  if (!displayRef) return null;
  return (
    <button
      className="btn btn-sm display-view-btn"
      onClick={() => {
        const ref = parseStoredDisplayRef(displayRef);
        if (ref) {
          setActiveDisplay({
            path: ref.path,
            kind: ref.kind,
            title: ref.title,
            sessionId: ref.sessionId ?? null,
            instanceId: createDisplayInstanceId(),
            submissionAccess: 'unavailable',
            postSubmitBehavior: ref.kind === 'html' && ref.postSubmitBehavior === 'close' ? 'close' : 'keep-open',
          });
        }
      }}
    >
      <Icon name="eye" size={12} /> {t('display.view')}
    </button>
  );
}
