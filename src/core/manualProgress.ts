import { useSyncExternalStore } from 'react';

// ============================================================
// 酒馆说明书章节阅读进度
// - 每个章节读到结尾（或点「跳过」）后记为已读，首页章节与顶部 Logo 的光点随之消除
// - 进度存 localStorage，刷新/重启后仍然保留
// ============================================================

export type ManualChapterId = 'one' | 'two' | 'three' | 'four';

export const MANUAL_CHAPTER_IDS: readonly ManualChapterId[] = ['one', 'two', 'three', 'four'];

const STORAGE_KEY = 'tavern-harness:manual-progress';
const EMPTY: ReadonlySet<ManualChapterId> = new Set();
const listeners = new Set<() => void>();

function isChapterId(value: unknown): value is ManualChapterId {
  return typeof value === 'string' && (MANUAL_CHAPTER_IDS as readonly string[]).includes(value);
}

function readRaw(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    // 隐私模式 / 禁用存储时按未读处理
    return null;
  }
}

// 以原始字符串为缓存键：存储未变化时返回同一个 Set，
// useSyncExternalStore 才能得到稳定的快照。
let cachedRaw: string | null | undefined;
let cached: ReadonlySet<ManualChapterId> = EMPTY;

export function completedManualChapters(): ReadonlySet<ManualChapterId> {
  const raw = readRaw();
  if (raw === cachedRaw) return cached;
  const completed = new Set<ManualChapterId>();
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const id of parsed) {
          if (isChapterId(id)) completed.add(id);
        }
      }
    } catch {
      /* 数据损坏时按未读处理 */
    }
  }
  cachedRaw = raw;
  cached = completed;
  return completed;
}

export function allManualChaptersCompleted(): boolean {
  const completed = completedManualChapters();
  return MANUAL_CHAPTER_IDS.every((id) => completed.has(id));
}

export function markManualChapterCompleted(id: ManualChapterId): void {
  const completed = new Set(completedManualChapters());
  if (completed.has(id)) return;
  completed.add(id);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(MANUAL_CHAPTER_IDS.filter((chapter) => completed.has(chapter))));
  } catch {
    /* 写入失败时本次仍通知，避免界面卡在未读状态 */
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) listeners.forEach((listener) => listener());
  });
}

export function useCompletedManualChapters(): ReadonlySet<ManualChapterId> {
  return useSyncExternalStore(subscribe, completedManualChapters, () => EMPTY);
}

export function useAllManualChaptersCompleted(): boolean {
  const completed = useCompletedManualChapters();
  return MANUAL_CHAPTER_IDS.every((id) => completed.has(id));
}
