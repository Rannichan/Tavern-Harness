import { useSyncExternalStore } from 'react';
import { readSharedUiState, SHARED_UI_STATE_KEYS, subscribeSharedUiState, writeSharedUiState } from './sharedUiState.ts';

// ============================================================
// 版本号与「版本记录已读」状态
// - APP_VERSION 由 vite.config.ts 的 define 从 package.json 注入，
//   运行期不读文件、不请求 npm registry。
// ============================================================

export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0';

const STORAGE_KEY = SHARED_UI_STATE_KEYS.lastSeenVersion;
const listeners = new Set<() => void>();

function readLastSeen(): string | null {
  return readSharedUiState(STORAGE_KEY);
}

export function hasUnseenVersion(): boolean {
  return readLastSeen() !== APP_VERSION;
}

export function markVersionSeen(): void {
  writeSharedUiState(STORAGE_KEY, APP_VERSION);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

subscribeSharedUiState(STORAGE_KEY, () => listeners.forEach((listener) => listener()));

/** 当前版本是否有尚未查看的版本记录（设置入口的小圆点） */
export function useHasUnseenVersion(): boolean {
  return useSyncExternalStore(subscribe, hasUnseenVersion, () => false);
}
