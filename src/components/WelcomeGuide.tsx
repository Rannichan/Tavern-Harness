import { useEffect, useRef, useState } from 'react';
import { useT } from '../core/i18n';
import { markWelcomeCompleted, useWelcomeVisible } from '../core/welcome';
import { useBackHandler } from '../core/useBackHandler';

// ============================================================
// 首次启动欢迎页
// - 四个步骤，只能点「下一步」推进，不能跳过 / 关闭
// - 步骤之间横向翻页；读完后记录完成状态，之后启动不再出现
// - 设置页可手动重看（不影响已完成的记录）
// ============================================================

const STEPS = [
  { emoji: '🫖', titleKey: 'welcome.step1.title', bodyKey: 'welcome.step1.body' },
  { emoji: '📖', titleKey: 'welcome.step2.title', bodyKey: 'welcome.step2.body' },
  { emoji: '💬', titleKey: 'welcome.step3.title', bodyKey: 'welcome.step3.body' },
  { emoji: '⭐', titleKey: 'welcome.step4.title', bodyKey: 'welcome.step4.body', featureKey: 'welcome.step4.feature' },
] as const;

/** 用不可见字符包住待强调的词语，渲染时按它切分并套上强调样式。 */
const FEATURE_MARKER = '\u0001';

function highlightFeature(feature: string): string {
  return `${FEATURE_MARKER}${feature}${FEATURE_MARKER}`;
}

function WelcomeBody({ text }: { text: string }) {
  if (!text.includes(FEATURE_MARKER)) return <p className="welcome-body">{text}</p>;
  const [before, feature, ...rest] = text.split(FEATURE_MARKER);
  if (!feature) return <p className="welcome-body">{before + rest.join('')}</p>;
  return (
    <p className="welcome-body">
      {before}
      <strong className="welcome-feature">{feature}</strong>
      {rest.join('')}
    </p>
  );
}

export function WelcomeGuide() {
  const visible = useWelcomeVisible();
  // 每次打开（首次或手动重看）都从第一步开始：挂载即重置，避免沿用上一次的页码。
  return visible ? <WelcomeFlow /> : null;
}

function WelcomeFlow() {
  const t = useT();
  const [index, setIndex] = useState(0);
  const [isLeaving, setIsLeaving] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const leaveTimerRef = useRef<number>();

  useEffect(() => {
    nextRef.current?.focus();
  }, [index]);

  useEffect(() => {
    // 欢迎页打开期间锁定背景滚动与快捷键，避免绕过流程。
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = 'hidden';
    document.body.classList.add('welcome-active');
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.key === 'Tab') {
        // 焦点只在卡片内的按钮之间循环；首页的「上一步」不可聚焦。
        const buttons = [...(overlayRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
          .filter((button) => button.getClientRects().length > 0);
        if (buttons.length === 0) return;
        event.preventDefault();
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.shiftKey ? -1 : 1;
        buttons[(index + step + buttons.length) % buttons.length]?.focus();
        return;
      }
      if ((event.key === 'Enter' || event.key === ' ') && event.target === document.body) {
        // 唯一的「下一步」按钮接管键盘推进，避免焦点漂到背景。
        event.preventDefault();
        nextRef.current?.click();
        return;
      }
      if (event.target instanceof Node && overlayRef.current?.contains(event.target)) return;
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      if (leaveTimerRef.current !== undefined) window.clearTimeout(leaveTimerRef.current);
      root.style.overflow = previousOverflow;
      document.body.classList.remove('welcome-active', 'welcome-revealing');
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  const isLast = index === STEPS.length - 1;

  const next = () => {
    if (isLeaving) return;
    if (isLast) {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        markWelcomeCompleted();
        return;
      }
      setIsLeaving(true);
      document.body.classList.add('welcome-revealing');
      leaveTimerRef.current = window.setTimeout(markWelcomeCompleted, 520);
      return;
    }
    setIndex((current) => current + 1);
  };

  const prev = () => {
    if (index === 0 || isLeaving) return;
    setIndex((current) => current - 1);
  };

  // 欢迎页是强制流程：返回键回到上一步，第一步时不退出应用。
  useBackHandler(() => {
    prev();
    return true;
  });

  return (
    <div
      className={`welcome-page${isLeaving ? ' is-leaving' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`welcome-title-${index}`}
      ref={overlayRef}
    >
      <div className="welcome-card card">
        <div className="welcome-progress" aria-hidden="true">
          {STEPS.map((item, dot) => (
            <span
              key={item.titleKey}
              className={`welcome-dot${dot <= index ? ' done' : ''}${dot === index ? ' current' : ''}`}
            />
          ))}
        </div>
        <div className="welcome-slides">
          <div className="welcome-track" style={{ transform: `translateX(-${index * 100}%)` }}>
            {STEPS.map((item, slide) => (
              <section
                key={item.titleKey}
                className={`welcome-slide${slide === index ? ' current' : ''}`}
                aria-hidden={slide !== index}
              >
                <div className="welcome-emoji" aria-hidden="true">{item.emoji}</div>
                <p className="welcome-step-count">
                  {t('welcome.stepCount', { current: slide + 1, total: STEPS.length })}
                </p>
                <h2 id={`welcome-title-${slide}`} className="welcome-title">{t(item.titleKey)}</h2>
                <WelcomeBody
                  text={t(item.bodyKey, 'featureKey' in item ? { feature: highlightFeature(t(item.featureKey)) } : undefined)}
                />
              </section>
            ))}
          </div>
        </div>
        <div className="welcome-actions">
          <button
            ref={nextRef}
            type="button"
            className="btn btn-primary welcome-next"
            onClick={next}
            disabled={isLeaving}
          >
            {isLast ? t('welcome.start') : t('welcome.next')}
          </button>
        </div>
        <button
          type="button"
          className={`welcome-back${index === 0 ? ' is-hidden' : ''}`}
          onClick={prev}
          disabled={index === 0 || isLeaving}
          tabIndex={index === 0 || isLeaving ? -1 : undefined}
        >
          {t('welcome.prev')}
        </button>
      </div>
    </div>
  );
}
