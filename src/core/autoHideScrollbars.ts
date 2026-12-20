// ============================================================
// 全局悬浮滚动条
//
// 原生滚动条会占据布局宽度、外观也随平台变化。这里把原生滚动条完全
// 隐藏（见 global.css），再以 position: fixed 的细条覆盖在滚动容器上：
//   * 只在容器滚动时出现，静止一段时间后淡出；
//   * 悬浮绘制，不参与 layout，出现/消失都不会让内容尺寸跳动。
//
// 滚动事件不冒泡，但可以在 document 上以 capture 捕获到所有容器。
// 启动时调用一次 installAutoHideScrollbars() 即可。
// ============================================================

const IDLE_HIDE_MS = 1400;
const THICKNESS = 6;
const EDGE_INSET = 3;
const MIN_THUMB = 28;

/** 普通内容上的滚动条层级：高于应用界面，低于各类弹窗。 */
export const BASE_SCROLLBAR_LAYER = 949;
/** 全屏遮罩：出现后背景不可交互，背景的滚动条也不应浮在模糊遮罩之上。 */
const COVERING_SELECTOR = '.modal-root, .display-modal-root, .ach-overlay, .init-error, .readonly-overlay';
/** 悬浮小窗只覆盖部分屏幕，不遮挡背景，不应影响背景滚动条。 */
const FLOATING_SELECTOR = '.display-pip';

interface ThumbPair {
  vertical: HTMLDivElement | null;
  horizontal: HTMLDivElement | null;
  timer: number;
}

interface ScrollMetrics {
  innerTop: number;
  innerLeft: number;
  innerWidth: number;
  innerHeight: number;
  scrollTop: number;
  scrollLeft: number;
  scrollWidth: number;
  scrollHeight: number;
}

const pairs = new WeakMap<Element, ThumbPair>();
/** 曾经创建过滚动条节点的容器：容器被移除后据此回收节点与空浮层。 */
const tracked = new Set<Element>();
const dirty = new Set<Element>();
const active = new Set<Element>();
/** 每个绘制层级一个浮层：同一层级的滚动条共用，跨层级时移动节点。 */
const layers = new Map<number, HTMLDivElement>();
let frame = 0;
let reconcileFrame = 0;
let installed = false;
let resizeObserver: ResizeObserver | null = null;

function layerFor(zIndex: number): HTMLDivElement {
  const existing = layers.get(zIndex);
  if (existing?.isConnected) return existing;
  const el = document.createElement('div');
  el.className = 'th-scrollbar-layer';
  el.style.zIndex = String(zIndex);
  el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  layers.set(zIndex, el);
  return el;
}

function isScrollbarNode(node: Node | null): boolean {
  return node instanceof Element && Boolean(node.closest('.th-scrollbar-layer'));
}

function pruneLayers(): void {
  for (const [zIndex, el] of layers) {
    if (!el.isConnected) {
      layers.delete(zIndex);
      continue;
    }
    if (el.childElementCount === 0) {
      el.remove();
      layers.delete(zIndex);
    }
  }
}

function getPair(el: Element): ThumbPair {
  let pair = pairs.get(el);
  if (!pair) {
    pair = { vertical: null, horizontal: null, timer: 0 };
    pairs.set(el, pair);
    tracked.add(el);
  }
  return pair;
}

/** 回收已被移除容器的滚动条节点，避免弹窗关闭后浮层一直留着。 */
function dropDetachedThumbs(): void {
  for (const el of tracked) {
    if (el.isConnected) continue;
    const pair = pairs.get(el);
    pair?.vertical?.remove();
    pair?.horizontal?.remove();
    pairs.delete(el);
    tracked.delete(el);
  }
  pruneLayers();
}

function getThumb(pair: ThumbPair, axis: 'vertical' | 'horizontal'): HTMLDivElement {
  if (axis === 'vertical') {
    pair.vertical ??= createThumb('th-scrollbar-thumb--v');
    return pair.vertical;
  }
  pair.horizontal ??= createThumb('th-scrollbar-thumb--h');
  return pair.horizontal;
}

function createThumb(axisClass: string): HTMLDivElement {
  const node = document.createElement('div');
  node.className = `th-scrollbar-thumb ${axisClass}`;
  return node;
}

function measure(el: Element): ScrollMetrics | null {
  if (el === document.documentElement) {
    const se = document.scrollingElement ?? document.documentElement;
    return {
      innerTop: 0,
      innerLeft: 0,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollTop: window.scrollY,
      scrollLeft: window.scrollX,
      scrollWidth: se.scrollWidth,
      scrollHeight: se.scrollHeight,
    };
  }
  if (!(el instanceof HTMLElement) || !el.isConnected) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    innerTop: rect.top + el.clientTop,
    innerLeft: rect.left + el.clientLeft,
    innerWidth: el.clientWidth,
    innerHeight: el.clientHeight,
    scrollTop: el.scrollTop,
    scrollLeft: el.scrollLeft,
    scrollWidth: el.scrollWidth,
    scrollHeight: el.scrollHeight,
  };
}

function positionVertical(node: HTMLDivElement, m: ScrollMetrics): boolean {
  if (m.scrollHeight - m.innerHeight <= 1) return false;
  const trackTop = m.innerTop + EDGE_INSET;
  const trackHeight = m.innerHeight - EDGE_INSET * 2;
  const thumbHeight = Math.max(MIN_THUMB, (trackHeight * m.innerHeight) / m.scrollHeight);
  if (thumbHeight >= trackHeight) return false;
  const maxScroll = m.scrollHeight - m.innerHeight;
  const progress = maxScroll > 0 ? Math.min(1, Math.max(0, m.scrollTop / maxScroll)) : 0;
  node.style.left = `${m.innerLeft + m.innerWidth - THICKNESS - EDGE_INSET}px`;
  node.style.top = `${trackTop + (trackHeight - thumbHeight) * progress}px`;
  node.style.height = `${thumbHeight}px`;
  return true;
}

function positionHorizontal(node: HTMLDivElement, m: ScrollMetrics): boolean {
  if (m.scrollWidth - m.innerWidth <= 1) return false;
  const trackLeft = m.innerLeft + EDGE_INSET;
  const trackWidth = m.innerWidth - EDGE_INSET * 2;
  const thumbWidth = Math.max(MIN_THUMB, (trackWidth * m.innerWidth) / m.scrollWidth);
  if (thumbWidth >= trackWidth) return false;
  const maxScroll = m.scrollWidth - m.innerWidth;
  const progress = maxScroll > 0 ? Math.min(1, Math.max(0, m.scrollLeft / maxScroll)) : 0;
  node.style.top = `${m.innerTop + m.innerHeight - THICKNESS - EDGE_INSET}px`;
  node.style.left = `${trackLeft + (trackWidth - thumbWidth) * progress}px`;
  node.style.width = `${thumbWidth}px`;
  return true;
}

function hidePair(pair: ThumbPair, immediate = false): void {
  for (const thumb of [pair.vertical, pair.horizontal]) {
    thumb?.classList.toggle('is-suppressed', immediate);
    thumb?.classList.remove('is-visible');
  }
}

function deactivate(el: Element, remove = false, immediate = true): void {
  dirty.delete(el);
  active.delete(el);
  resizeObserver?.unobserve(el);

  const pair = pairs.get(el);
  if (!pair) return;
  window.clearTimeout(pair.timer);
  hidePair(pair, immediate);
  if (remove) {
    pair.vertical?.remove();
    pair.horizontal?.remove();
    pairs.delete(el);
    tracked.delete(el);
    pruneLayers();
  }
}

function isRenderable(el: Element): boolean {
  if (el === document.documentElement) return true;
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse';
}

function reconcileActive(): void {
  reconcileFrame = 0;
  for (const el of [...active]) {
    if (!isRenderable(el)) deactivate(el, !el.isConnected);
    else dirty.add(el);
  }
  if (dirty.size > 0 && frame === 0) frame = window.requestAnimationFrame(flush);
}

function scheduleReconcile(): void {
  if (reconcileFrame === 0) reconcileFrame = window.requestAnimationFrame(reconcileActive);
}

function hideForTransition(event: Event): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  for (const el of [...active]) {
    if (el === target || target.contains(el)) deactivate(el);
  }
}

function zIndexOf(el: Element): number | null {
  const value = Number.parseInt(window.getComputedStyle(el).zIndex, 10);
  return Number.isFinite(value) ? value : null;
}

/** 当前最上层的全屏遮罩（按 z-index，同层级时取文档顺序靠后的）。 */
function topmostCoveringOverlay(): Element | null {
  let top: Element | null = null;
  let topZ = Number.NEGATIVE_INFINITY;
  for (const candidate of document.querySelectorAll(COVERING_SELECTOR)) {
    if (!isRenderable(candidate)) continue;
    const zIndex = zIndexOf(candidate) ?? 0;
    if (zIndex >= topZ) {
      top = candidate;
      topZ = zIndex;
    }
  }
  return top;
}

/**
 * 滚动条应该画在哪一层：
 * - 浮窗内：浮窗之上，保证自己的滚动条可见；
 * - 被全屏遮罩覆盖的背景内容：null，不绘制，避免细条糊在模糊背景之上；
 * - 其余情况：应用内容之上、弹窗之下。
 */
export function resolveScrollbarLayer(input: {
  floatingZIndex: number | null;
  coveringZIndex: number | null;
  insideCovering: boolean;
}): number | null {
  if (input.floatingZIndex != null) return input.floatingZIndex + 1;
  if (input.coveringZIndex == null) return BASE_SCROLLBAR_LAYER;
  return input.insideCovering ? input.coveringZIndex + 1 : null;
}

function scrollbarLayer(el: Element): number | null {
  const floating = el.closest(FLOATING_SELECTOR);
  const covering = topmostCoveringOverlay();
  return resolveScrollbarLayer({
    floatingZIndex: floating ? zIndexOf(floating) : null,
    coveringZIndex: covering ? zIndexOf(covering) : null,
    insideCovering: covering != null && covering.contains(el),
  });
}

function update(el: Element): void {
  const metrics = measure(el);
  if (!metrics || !isRenderable(el)) {
    deactivate(el, !el.isConnected);
    return;
  }
  const zIndex = scrollbarLayer(el);
  if (zIndex == null) {
    deactivate(el);
    return;
  }
  const pair = getPair(el);
  const layer = layerFor(zIndex);
  const vertical = getThumb(pair, 'vertical');
  const horizontal = getThumb(pair, 'horizontal');
  if (vertical.parentElement !== layer) layer.appendChild(vertical);
  if (horizontal.parentElement !== layer) layer.appendChild(horizontal);
  const hasVertical = positionVertical(vertical, metrics);
  const overflowX = el === document.documentElement ? '' : window.getComputedStyle(el).overflowX;
  const hasHorizontal = overflowX !== 'hidden' && overflowX !== 'clip'
    && positionHorizontal(horizontal, metrics);

  vertical.classList.remove('is-suppressed');
  horizontal.classList.remove('is-suppressed');
  vertical.classList.toggle('is-visible', hasVertical);
  horizontal.classList.toggle('is-visible', hasHorizontal);
  active.add(el);
  resizeObserver?.observe(el);

  window.clearTimeout(pair.timer);
  pair.timer = window.setTimeout(() => {
    hidePair(pair);
    active.delete(el);
    resizeObserver?.unobserve(el);
    // 容器已被移除时顺手回收浮层节点（WeakMap 无法清理 DOM 引用）。
    if (!el.isConnected) {
      pair.vertical?.remove();
      pair.horizontal?.remove();
      pairs.delete(el);
    }
  }, IDLE_HIDE_MS);
}

function flush(): void {
  frame = 0;
  for (const el of dirty) update(el);
  dirty.clear();
}

function onScroll(event: Event): void {
  const target = event.target;
  let el: Element;
  if (target === document) el = document.documentElement;
  else if (target instanceof Element) el = target;
  else return;

  for (const activeEl of [...active]) {
    if (activeEl !== el) deactivate(activeEl, false, false);
  }
  dirty.add(el);
  if (frame === 0) frame = window.requestAnimationFrame(flush);
}

export function installAutoHideScrollbars(): void {
  if (typeof document === 'undefined' || installed) return;
  installed = true;

  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('transitionrun', hideForTransition, { capture: true, passive: true });
  document.addEventListener('animationstart', hideForTransition, { capture: true, passive: true });

  resizeObserver = new ResizeObserver(scheduleReconcile);
  const mutationObserver = new MutationObserver((records) => {
    const relevant = records.filter((record) => !isScrollbarNode(record.target));
    if (relevant.length === 0) return;

    dropDetachedThumbs();
    for (const el of [...active]) {
      if (!el.isConnected) {
        deactivate(el, true);
        continue;
      }
      if (relevant.some((record) => {
        if (record.type !== 'attributes' || !(record.target instanceof Element) || !record.target.contains(el)) return false;
        // 横向导航滚动时会更新自身的溢出提示 class；这不应中断正在显示的滚动条。
        return record.target !== el || !(el instanceof HTMLElement) || !el.matches('[data-hscroll]');
      })) {
        deactivate(el);
      }
    }
    // 弹窗挂载 / 卸载会改变滚动条层级：重新计算仍在显示的滚动条。
    scheduleReconcile();
  });
  mutationObserver.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'open'],
  });

  window.addEventListener('resize', () => {
    for (const el of [...active]) deactivate(el);
  });
}
