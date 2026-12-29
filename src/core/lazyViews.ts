export type LazyView = 'characters' | 'settings' | 'stats';

/**
 * 懒加载视图是否应在本帧渲染。
 *
 * 已访问记录由 effect 写入，切换后的首帧还不会有当前视图；只检查该记录会让
 * 主区域短暂地没有任何激活视图。当前视图必须按 activeView 立即渲染，访问过
 * 的视图则保留挂载，避免切回时丢失滚动位置和内部状态。
 */
export function shouldMountLazyView(
  view: LazyView,
  activeView: string,
  mountedViews: readonly string[],
): boolean {
  return activeView === view || mountedViews.includes(view);
}
