/**
 * Android 硬件返回键的分层导航。
 *
 * Capacitor 的 backButton 事件只在 Android 原生壳里触发。Dialog、浮层菜单、
 * 移动端侧边栏等临时 UI 通过 registerBackHandler 把自己压入返回处理器栈，
 * 后注册的优先（类似 Activity / Fragment 的返回栈）。没有临时 UI 时，再按
 * “子页面 → 会话 → 主页面 → 退出应用”的顺序逐层后退。
 */

export type BackHandler = () => boolean | void;

const backHandlers: BackHandler[] = [];

/** 注册返回键处理器；返回的函数用于组件关闭时注销。后注册的优先。 */
export function registerBackHandler(handler: BackHandler): () => void {
  backHandlers.push(handler);
  return () => {
    const index = backHandlers.lastIndexOf(handler);
    if (index >= 0) backHandlers.splice(index, 1);
  };
}

export function hasBackHandler(): boolean {
  return backHandlers.length > 0;
}

/** 从栈顶向下调用处理器；返回 true 表示这次返回键已被消费。 */
export function runBackHandlers(): boolean {
  for (let index = backHandlers.length - 1; index >= 0; index--) {
    if (backHandlers[index]() !== false) return true;
  }
  return false;
}

export interface AndroidBackState {
  hasPendingConfirmation: boolean;
  hasOverlay: boolean;
  activeDisplayCount: number;
  activeView: string;
  activeSessionId: number | null;
}

export type AndroidBackAction =
  | 'reject-confirmation'
  | 'close-overlay'
  | 'close-display'
  | 'show-chat'
  | 'show-home'
  | 'exit';

/** 决定一次 Android 返回键应该退掉哪一层。 */
export function resolveAndroidBackAction(state: AndroidBackState): AndroidBackAction {
  if (state.hasPendingConfirmation) return 'reject-confirmation';
  // 文件展示窗口的层级（z-index 902 / 950）高于普通 Modal（901），
  // 例如从工作区文件管理器里点开预览时，返回键应先关闭预览窗口。
  if (state.activeDisplayCount > 0) return 'close-display';
  if (state.hasOverlay) return 'close-overlay';
  if (state.activeView !== 'chat') return 'show-chat';
  if (state.activeSessionId != null) return 'show-home';
  return 'exit';
}
