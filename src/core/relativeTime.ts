import { translate } from './i18n.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 4 * WEEK;

/**
 * 侧边栏会话显示“最近活动时间”的相对格式：
 * just now / 5 mins ago / 2 hrs ago / 3 days ago / 1 wk ago。
 * 超过 4 周按月份计（4 周 = 1 个月），避免侧边栏出现过大的周数。
 * 文案按当前界面语言翻译（英文 ago / 中文“前”）。
 */
export function formatRelativeTime(timestamp: number, now: number = Date.now()): string {
  const elapsed = Math.max(0, now - timestamp);
  if (elapsed < MINUTE) return translate('nav.justNow');
  if (elapsed < HOUR) {
    const mins = Math.floor(elapsed / MINUTE);
    return translate('nav.minutesAgo', { n: mins, s: mins === 1 ? '' : 's' });
  }
  if (elapsed < DAY) {
    const hrs = Math.floor(elapsed / HOUR);
    return translate('nav.hoursAgo', { n: hrs, s: hrs === 1 ? '' : 's' });
  }
  if (elapsed < WEEK) {
    const days = Math.floor(elapsed / DAY);
    return translate('nav.daysAgo', { n: days, s: days === 1 ? '' : 's' });
  }
  const wks = Math.floor(elapsed / WEEK);
  if (elapsed <= 4 * WEEK) return translate('nav.weeksAgo', { n: wks, s: wks === 1 ? '' : 's' });
  const mos = Math.floor(elapsed / MONTH);
  return translate('nav.monthsAgo', { n: mos, s: mos === 1 ? '' : 's' });
}
