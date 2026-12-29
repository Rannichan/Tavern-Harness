import type { ChatFontId } from '../types/models';

/** 会话气泡正文字体，按设置页顺序排列；默认宋体并置顶。 */
export const CHAT_FONTS: readonly ChatFontId[] = ['songti', 'kaiti', 'fangsong', 'default'];

export function isChatFontId(value: unknown): value is ChatFontId {
  return typeof value === 'string' && (CHAT_FONTS as readonly string[]).includes(value);
}

/** 把字体偏好写到根节点；CSS 只对 .bubble-text 生效，界面其余区域保持当前字体。 */
export function applyChatFont(font: ChatFontId | null | undefined): void {
  const root = document.documentElement;
  if (isChatFontId(font) && font !== 'default') root.dataset.chatFont = font;
  else delete root.dataset.chatFont;
}
