import { useSyncExternalStore } from 'react';

// ============================================================
// 首次启动欢迎流程进度
// - 四步欢迎页必须逐步读完，不能跳过
// - 读完后记为已完成并写入 localStorage，之后启动直接进入应用
// ============================================================

const STORAGE_KEY = 'tavern-harness:welcome-completed';
const listeners = new Set<() => void>();
/** localStorage 不可用（隐私模式）时的会话内兜底，避免用户卡在欢迎流程里。 */
let memoryCompleted = false;
/** 设置页手动重看：临时打开欢迎页，不改变已完成记录。 */
let replayRequested = false;

function readRaw(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    // 隐私模式 / 禁用存储时按未完成处理
    return null;
  }
}

/** 只有写入过 '1' 才算完成；其他脏数据一律视为未完成。 */
export function isWelcomeCompleted(): boolean {
  return memoryCompleted || readRaw() === '1';
}

export function markWelcomeCompleted(): void {
  const alreadyCompleted = memoryCompleted || readRaw() === '1';
  // 手动重看（replay）结束后必须关闭，即使完成状态早已写入。
  replayRequested = false;
  if (alreadyCompleted) {
    listeners.forEach((listener) => listener());
    return;
  }
  memoryCompleted = true;
  try {
    localStorage.setItem(STORAGE_KEY, '1');
  } catch {
    /* 写入失败时本次仍通知，避免界面卡在欢迎流程 */
  }
  listeners.forEach((listener) => listener());
}

/**
 * 从设置页手动重看欢迎页：只临时打开，不清除「已完成」记录，
 * 因此重看结束后下次启动仍直接进入应用。
 */
export function requestWelcomeReplay(): void {
  if (replayRequested) return;
  replayRequested = true;
  listeners.forEach((listener) => listener());
}

export function isWelcomeVisible(): boolean {
  return replayRequested || !isWelcomeCompleted();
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

export function useWelcomeCompleted(): boolean {
  return useSyncExternalStore(subscribe, isWelcomeCompleted, () => false);
}

/** 欢迎页当前是否应显示：首次未完成，或用户从设置页手动重看。 */
export function useWelcomeVisible(): boolean {
  return useSyncExternalStore(subscribe, isWelcomeVisible, () => false);
}
