/** 懒加载视图首次加载时的占位，避免切换后主区域出现空白帧。 */
export function ViewLoading({ label }: { label: string }) {
  return (
    <div className="view-loading" role="status" aria-label={label} aria-busy="true">
      <span className="spinner" aria-hidden="true" />
    </div>
  );
}
