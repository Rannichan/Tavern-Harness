import type { CSSProperties } from 'react';
import { useStore } from '../store/store';

interface Snowflake {
  x: number;
  y: number;
  size: number;
  duration: number;
  delay: number;
  drift: number;
  rotate: number;
  opacity: number;
}

// 固定分布而不是每次渲染随机生成：调整主题或重新挂载时雪花不会跳位。
const SNOWFLAKES: readonly Snowflake[] = Array.from({ length: 26 }, (_, index) => {
  const duration = 14 + (index * 5) % 9;
  const progress = (index * 0.61803398875) % 1;
  return {
    x: 3 + (index * 37 + 7) % 94,
    y: 4 + (index * 53 + 11) % 91,
    size: 9 + (index * 7) % 9,
    duration,
    delay: -(progress * duration),
    drift: (index % 2 === 0 ? 1 : -1) * (14 + (index * 11) % 34),
    rotate: (index % 2 === 0 ? 1 : -1) * (120 + (index * 17) % 200),
    opacity: 0.28 + ((index * 13) % 41) / 100,
  };
});

/**
 * 全屏装饰雪层：本身不接收指针事件，由「氛围特效」设置控制，可与任意主题搭配。
 * 减少动态效果时保留静态雪点；雪层位于弹窗与菜单之下，不遮挡交互。
 */
export function Snowfall() {
  const atmosphereEffect = useStore((state) => state.settings?.atmosphereEffect ?? 'off');
  if (atmosphereEffect !== 'snow') return null;

  return (
    <div className="snowfall" aria-hidden="true">
      {SNOWFLAKES.map((flake, index) => (
        <span
          key={index}
          className="snowfall-flake"
          style={{
            '--snow-x': `${flake.x}%`,
            '--snow-y': `${flake.y}%`,
            '--snow-size': `${flake.size}px`,
            '--snow-duration': `${flake.duration}s`,
            '--snow-delay': `${flake.delay.toFixed(2)}s`,
            '--snow-drift': `${flake.drift}px`,
            '--snow-rotate': `${flake.rotate}deg`,
            '--snow-opacity': flake.opacity,
          } as CSSProperties}
        />
      ))}
    </div>
  );
}
