import { Children, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import DOMPurify from 'dompurify';
import { renderMarkdown, highlightMentions, highlightSkillReferences } from '../core/markdown';
import { useT } from '../core/i18n';
import { useAvatarImageUrl } from '../core/avatarThumbnail';
import { useBackHandler } from '../core/useBackHandler';

// ============================================================
// 通用弹窗容器（Portal 到 body，避开祖先 backdrop-filter 产生的
// 包含块，保证全页面居中、遮罩覆盖全屏、点击可用）
// ============================================================

type ModalSize = 'compact' | 'standard' | 'wide';

export function Modal({
  onClose,
  size = 'standard',
  className,
  showOverlay = true,
  children,
}: {
  onClose: () => void;
  size?: ModalSize;
  className?: string;
  /** 已嵌套在其他弹窗内时，可以关闭这一层遮罩，避免背景被重复变暗。 */
  showOverlay?: boolean;
  children: React.ReactNode;
}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useBackHandler(() => {
    onCloseRef.current();
    return true;
  });

  return createPortal(
    <>
      {showOverlay && <div className="overlay" />}
      <div className="modal-root" onClick={(e) => e.stopPropagation()}>
        <div className={`modal modal-size-${size} card fade-up ${className ?? ''}`.trim()}>
          {children}
        </div>
      </div>
    </>,
    document.body
  );
}

// ============================================================
// Markdown 渲染组件（支持数学公式 + 代码高亮）
// ============================================================

interface MdProps {
  text: string;
  mathEnabled?: boolean;
  mentionNames?: string[];
  skillCommands?: string[];
}

/** LRU cache for sanitized Markdown. */
const MARKDOWN_CACHE_LIMIT = 500;
const MARKDOWN_CACHE_MAX_CHARS = 8 * 1024 * 1024;
const MARKDOWN_CACHE_MAX_TEXT = 100_000;
const markdownCache = new Map<string, string>();
let markdownCacheChars = 0;
const MENTION_SEPARATOR = '\u0000';

function trimMarkdownCache(): void {
  while (
    (markdownCache.size > MARKDOWN_CACHE_LIMIT || markdownCacheChars > MARKDOWN_CACHE_MAX_CHARS)
    && markdownCache.size > 1
  ) {
    const oldest = markdownCache.keys().next().value;
    if (oldest == null) break;
    const html = markdownCache.get(oldest);
    if (html != null) markdownCacheChars -= oldest.length + html.length;
    markdownCache.delete(oldest);
  }
}

function renderSanitizedMarkdown(text: string, mathEnabled: boolean, mentionKey: string, skillKey: string): string {
  const key = `${mathEnabled ? 1 : 0}\u0001${mentionKey}\u0001${skillKey}\u0001${text}`;
  const cached = markdownCache.get(key);
  if (cached != null) {
    // 刷新 LRU 顺序。
    markdownCache.delete(key);
    markdownCache.set(key, cached);
    return cached;
  }
  let html = renderMarkdown(text, { mathEnabled });
  const mentionNames = mentionKey ? mentionKey.split(MENTION_SEPARATOR) : [];
  if (mentionNames.length > 0) html = highlightMentions(html, mentionNames);
  const skillCommands = skillKey ? skillKey.split(MENTION_SEPARATOR) : [];
  if (skillCommands.length > 0) html = highlightSkillReferences(html, skillCommands);
  const sanitized = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ALLOW_UNKNOWN_PROTOCOLS: false,
  });
  // 超长文本（例如大段工具输出）只渲染不缓存：重新解析一次比长期占内存划算。
  if (text.length <= MARKDOWN_CACHE_MAX_TEXT) {
    markdownCache.set(key, sanitized);
    markdownCacheChars += key.length + sanitized.length;
    trimMarkdownCache();
  }
  return sanitized;
}

export function Markdown({ text, mathEnabled = true, mentionNames = [], skillCommands = [] }: MdProps) {
  // 调用方每次渲染都会新建数组，直接用数组做依赖会让缓存永远失效；
  // 这里把它们折叠成内容键。
  const mentionKey = mentionNames.join(MENTION_SEPARATOR);
  const skillKey = skillCommands.join(MENTION_SEPARATOR);
  const html = useMemo(
    () => renderSanitizedMarkdown(text, mathEnabled, mentionKey, skillKey),
    [text, mathEnabled, mentionKey, skillKey],
  );

  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}

// ============================================================
// 统一瀑布流（按当前最短列放置，避免浏览器多栏布局分配差异）
// ============================================================

function sameLayout(left: number[][], right: number[][]): boolean {
  return left.length === right.length
    && left.every((column, index) => column.length === right[index].length
      && column.every((item, itemIndex) => item === right[index][itemIndex]));
}

export function MasonryGrid({ children }: { children: React.ReactNode }) {
  const gridRef = useRef<HTMLDivElement>(null);
  const items = Children.toArray(children);
  const [columnCount, setColumnCount] = useState(1);
  const [revision, setRevision] = useState(0);
  const [layout, setLayout] = useState<number[][]>([]);

  const updateColumnCount = useCallback(() => {
    const grid = gridRef.current;
    if (!grid) return;
    if (grid.clientWidth === 0) return;
    const styles = getComputedStyle(grid);
    const minColumnWidth = Number.parseFloat(styles.getPropertyValue('--masonry-column-min-width'));
    const gap = Number.parseFloat(styles.getPropertyValue('--masonry-gap'));
    if (!Number.isFinite(minColumnWidth) || !Number.isFinite(gap)) return;
    setColumnCount(Math.max(1, Math.floor((grid.clientWidth + gap) / (minColumnWidth + gap))));
  }, []);

  useLayoutEffect(() => {
    updateColumnCount();
    const grid = gridRef.current;
    if (!grid) return;
    const observer = new ResizeObserver(updateColumnCount);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [updateColumnCount]);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    if (grid.clientWidth === 0) return;
    const gap = Number.parseFloat(getComputedStyle(grid).getPropertyValue('--masonry-gap'));
    const heights = Array.from({ length: columnCount }, () => 0);
    const nextLayout = Array.from({ length: columnCount }, () => [] as number[]);
    const elementsByIndex = new Map(
      Array.from(grid.querySelectorAll<HTMLElement>('.masonry-item')).map((element) => [Number(element.dataset.index), element])
    );
    for (let index = 0; index < items.length; index += 1) {
      const element = elementsByIndex.get(index);
      if (!element) return;
      const targetColumn = heights.reduce((shortest, height, column) => height < heights[shortest] ? column : shortest, 0);
      nextLayout[targetColumn].push(index);
      heights[targetColumn] += element.offsetHeight + gap;
    }
    setLayout((current) => sameLayout(current, nextLayout) ? current : nextLayout);
  }, [children, columnCount, revision, items.length]);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const observer = new ResizeObserver(() => setRevision((current) => current + 1));
    for (const item of grid.querySelectorAll('.masonry-item')) observer.observe(item);
    return () => observer.disconnect();
  }, [items.length, layout]);

  const visibleLayout = layout.flat().length === items.length
    ? layout
    : [items.map((_, index) => index)];

  return (
    <div ref={gridRef} className="char-grid">
      {visibleLayout.map((column, index) => (
        <div key={index} className="char-grid-column">
          {column.map((itemIndex) => (
            <div key={itemIndex} className="masonry-item" data-index={itemIndex}>
              {items[itemIndex]}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ============================================================
// 头像（彩色首字母 / 图片）
// ============================================================

/** Convert an image URL to a CSS `url()` value. */
function cssImageUrl(url: string): string {
  return /^data:[^,]*;base64,/i.test(url) ? `url("${url}")` : `url(${JSON.stringify(url)})`;
}

/** Avatar with image-thumbnail support. */
export const Avatar = memo(function Avatar({
  name,
  colorOrdinal,
  imageUrl,
  size = 'sm',
}: {
  name: string;
  colorOrdinal?: number;
  imageUrl?: string | null;
  size?: 'sm' | 'xs' | 'lg';
}) {
  const cls = size === 'lg' ? 'avatar' : size === 'xs' ? 'avatar xs' : 'avatar sm';
  const hue = (colorOrdinal ?? 0) % 6;
  const displayUrl = useAvatarImageUrl(imageUrl);
  if (displayUrl) {
    // 用背景图而不是 <img>：微信 Android 内置浏览器会对 <img> 的长按弹出
    // “发送给朋友 / 保存图片”。命中测试落在宿主 div 上就不会触发原生菜单；
    // pointer-events: none 再让点击/滚动继续冒泡给外层（见 global.css）。
    return (
      <div
        className={`${cls} avatar-image`}
        role="img"
        aria-label={name}
        style={{ backgroundImage: cssImageUrl(displayUrl) }}
      />
    );
  }
  return <div className={`${cls} avatar-hue-${hue}`}>{name.slice(0, 1)}</div>;
});

// ============================================================
// 附件卡片：图片显示可放大的缩略图，其他文件显示图标和文件名
// ============================================================

export function AttachCard({
  name,
  src,
  onRemove,
  compact = false,
  thumbnail = false,
}: {
  name: string;
  src?: string;
  onRemove?: () => void;
  compact?: boolean;
  /** 消息内图片使用圆角方形缩略图，不显示文件名。 */
  thumbnail?: boolean;
}) {
  const t = useT();
  const [previewing, setPreviewing] = useState(false);
  const isImage = typeof src === 'string' && (src.startsWith('data:image/') || /\.(png|jpe?g|gif|webp|svg|bmp)(?:$|[?#])/i.test(src));
  const compactImage = isImage && compact;
  const thumbnailImage = isImage && thumbnail;
  const displayLabel = thumbnailImage ? t('common.image') : name;
  return (
    <>
      <div className={`attach-card ${isImage ? 'attach-card-image' : ''}${compactImage ? ' attach-card-compact' : ''}${thumbnailImage ? ' attach-card-message-image' : ''}`}>
        {isImage ? (
          <button type="button" className="attach-thumb-button" onClick={() => setPreviewing(true)} aria-label={displayLabel} title={displayLabel}>
            <img className="attach-thumb" src={src} alt={displayLabel} />
          </button>
        ) : <span className="attach-card-icon">📎</span>}
        {!compactImage && !thumbnailImage && <span className="attach-card-name" title={name}>{name}</span>}
        {onRemove && (
          <button
            type="button"
            className="attach-rm"
            onClick={onRemove}
            title={t('common.removeAttachment')}
            aria-label={t('common.removeAttachment')}
          >
            <Icon name="x" size={11} />
          </button>
        )}
      </div>
      {previewing && isImage && (
        <Modal onClose={() => setPreviewing(false)} size="wide" className="image-preview-modal">
          <div className="modal-head">
            <span>{displayLabel}</span>
            <button className="icon-btn" onClick={() => setPreviewing(false)} aria-label={t('common.close')}><Icon name="x" /></button>
          </div>
          <div className="image-preview-body" onClick={() => setPreviewing(false)}>
            <img src={src} alt={name} />
          </div>
        </Modal>
      )}
    </>
  );
}

// ============================================================
// 群聊头像拼贴（方框内嵌套至多 4 位参与角色头像）
// ============================================================

export interface SessionMember {
  name: string;
  colorOrdinal: number;
  imageUrl?: string | null;
}

function GroupCollage({ members }: { members: SessionMember[] }) {
  // 始终渲染 2×2 四宫格；成员不足 4 位时空余格子留空
  return (
    <div className="gcollage gcollage-m4">
      {[0, 1, 2, 3].map((i) => {
        const m = members[i];
        return (
          <div key={i} className="gslot">
            {m ? <Avatar name={m.name} colorOrdinal={m.colorOrdinal} imageUrl={m.imageUrl} size="xs" /> : null}
          </div>
        );
      })}
    </div>
  );
}

// ============================================================
// 会话头像（模式图标 / 群聊拼贴）
// ============================================================

export function SessionVisual({
  mode,
  npcName,
  hue,
  imageUrl,
  members,
  size = 'sm',
}: {
  mode: string;
  npcName?: string;
  hue?: number;
  imageUrl?: string | null;
  members?: SessionMember[];
  size?: 'sm' | 'lg';
}) {
  if (mode === 'STANDARD') {
    return (
      <div className="svc">
        <span>💬</span>
      </div>
    );
  }
  if (mode === 'NPC') {
    return (
      <div className={`svc svc-single ${size === 'lg' ? 'svc-group-lg' : ''}`}>
        <Avatar name={npcName ?? 'NPC'} colorOrdinal={hue ?? 0} imageUrl={imageUrl} />
      </div>
    );
  }
  // GROUP
  return (
    <div className={`svc svc-group ${size === 'lg' ? 'svc-group-lg' : ''}`}>
      <GroupCollage members={members ?? []} />
    </div>
  );
}

// ============================================================
// 折叠面板（Thinking / 工具调用卡片共用）
// ============================================================

export function Collapse({
  title,
  icon,
  preview,
  children,
  accent = 'default',
  defaultOpen = false,
  live = false,
}: {
  title: string;
  icon?: string;
  preview?: string;
  children: React.ReactNode;
  accent?: 'think' | 'default';
  defaultOpen?: boolean;
  live?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(defaultOpen);
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientHeight > 0) setOverflow(el.scrollHeight > el.clientHeight + 4);
      // 流式进行中：实时跟随最新内容（钉在底部，展示最新的一行/一段）
      if (live && open) el.scrollTop = el.scrollHeight;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [preview, children, live, open]);

  const cls = `collp ${accent !== 'default' ? `collp-${accent}` : ''}`;
  return (
    <div className={cls}>
      <button className="collp-head" onClick={() => setOpen(!open)}>
        {icon && <span className="collp-icon">{icon}</span>}
        <span className="collp-title">{title}</span>
        {live && <span className="collp-live"><span className="spinner" style={{ width: 12, height: 12 }} /></span>}
        <span className="app-caret collp-arrow" aria-hidden="true" style={{ transform: open ? 'rotate(180deg)' : undefined }} />
      </button>
      {open && (
        <div className="collp-body">
          <div ref={contentRef} className="collp-content">{children}</div>
          {overflow && !preview && <div className="collp-more">{t('chat.collpMore')}</div>}
        </div>
      )}
      {!open && preview && (
        <div className={`collp-preview ${live ? 'live' : ''}`}>
          {/* 流式中只显示最新的一行内容，否则显示开头预览 */}
          {live ? (preview.trim().split('\n').filter(Boolean).slice(-1)[0] ?? '') : preview.slice(0, 120)}
          {!live && preview.length > 120 ? '…' : ''}
        </div>
      )}
    </div>
  );
}

// ============================================================
// 图标（轻量内联 SVG，避免依赖图标库）
// ============================================================

const ICONS: Record<string, React.ReactNode> = {
  send: <path d="M3 11.5 21 3l-8.5 18-2.5-7.5L3 11.5z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  refresh: <path d="M21 12a9 9 0 1 1-3-6.7M21 3v6h-6" />,
  sparkles: <><path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8L12 3z" /><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" /></>,
  settings: <path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />,
  users: <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />,
  book: <><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /></>,
  file: <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zM14 2v6h6" />,
  trophy: <><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18" /><path d="M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" /><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" /></>,
  more: <><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></>,
  menu: <><path d="M4 6h16" /><path d="M4 12h16" /><path d="M4 18h16" /></>,
  image: <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" /></>,
  cpu: <><rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" /><path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2" /></>,
  phone: <><rect x="6" y="2" width="12" height="20" rx="2" /><path d="M11 18h2" /></>,
  check: <path d="M20 6 9 17l-5-5" />,
  cancel: <path d="M18 6 6 18M6 6l12 12" />,
  x: <path d="M18 6 6 18M6 6l12 12" />,
  share: <><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" /><path d="m16 6-4-4-4 4M12 2v13" /></>,
  'open-in-new': <><path d="M14 3h7v7M21 3l-9 9" /><path d="M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6" /></>,
  sort: <><path d="M11 5h10M11 9h7M11 13h4" /><path d="m3 17 3 3 3-3M6 20V4" /></>,
  pencil: <><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5l-5 1 1-5Z" /><path d="m15 5 4 4" /></>,
  upload: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m17 8-5-5-5 5M12 3v12" /></>,
  download: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5M12 15V3" /></>,
  import: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M17 14l-5 5-5-5M12 19V7" /></>,
  pin: <><path d="M9 4h6M12 4v3l4 3v3h-8v-3l4-3" /><path d="M12 13v7" /></>,
  shield: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
  unlock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 7.4-1.9" /></>,
  'git-branch': <><path d="M6 3v12" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></>,
  'zoom-in': <><circle cx="11" cy="11" r="7" /><path d="m21 21-4.35-4.35M11 8v6M8 11h6" /></>,
  'zoom-out': <><circle cx="11" cy="11" r="7" /><path d="m21 21-4.35-4.35M8 11h6" /></>,
  pip: <><rect x="3" y="5" width="18" height="14" rx="2" /><rect x="11" y="11" width="8" height="6" rx="1" /></>,
  'pip-exit': <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m14 14 5-5M15 9h4v4" /></>,
  'text-wrap': <><path d="M4 6h13a4 4 0 0 1 0 8H9" /><path d="m12 11-3 3 3 3M4 18h3" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" /></>,
  'eye-off': <><path d="m3 3 18 18" /><path d="M10.6 5.2A11.8 11.8 0 0 1 12 5c6.5 0 10 7 10 7a17.7 17.7 0 0 1-2.1 3.1M6.6 6.6C3.7 8.4 2 12 2 12s3.5 7 10 7a10.7 10.7 0 0 0 4.1-.8" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>,
  speaker: <><path d="M11 5 6 9H2v6h4l5 4V5z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /></>,
  'speaker-off': <><path d="M11 5 6 9H2v6h4l5 4V5z" /><path d="m16 9 5 5M21 9l-5 5" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" /></>,
  moon: <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />,
  folder: <><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></>,
  copy: <><rect x="8" y="8" width="13" height="13" rx="2" /><path d="M5 16V6a2 2 0 0 1 2-2h10" /></>,
  play: <><path d="M6 4l14 8-14 8z" /></>,
  star: <path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />,
};

export function Icon({ name, size = 15 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      {ICONS[name] ?? ICONS.more}
    </svg>
  );
}
