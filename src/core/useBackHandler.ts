import { useEffect, useRef } from 'react';
import { registerBackHandler, type BackHandler } from './backNavigation';

/**
 * 在组件 / 状态存在期间注册 Android 返回键处理器。
 * 传 null 表示当前没有可处理的层；处理器始终读取最新闭包。
 */
export function useBackHandler(handler: BackHandler | null): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const active = handler !== null;
  useEffect(() => {
    if (!active) return;
    return registerBackHandler(() => handlerRef.current?.());
  }, [active]);
}
