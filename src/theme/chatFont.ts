import type { ChatFontId, ChatFontSize } from '../types/models';

/** 会话气泡正文字体，按设置页顺序排列；默认宋体并置顶。 */
export const CHAT_FONTS: readonly ChatFontId[] = ['songti', 'kaiti', 'fangsong', 'default'];

/** 会话气泡正文字号（px），按设置页顺序排列；默认与界面正文一致。 */
export const CHAT_FONT_SIZES: readonly ChatFontSize[] = [12, 13, 14, 15, 16, 18, 20];

export const DEFAULT_CHAT_FONT_SIZE: ChatFontSize = 14;

export function isChatFontId(value: unknown): value is ChatFontId {
  return typeof value === 'string' && (CHAT_FONTS as readonly string[]).includes(value);
}

export function isChatFontSize(value: unknown): value is ChatFontSize {
  return typeof value === 'number' && (CHAT_FONT_SIZES as readonly number[]).includes(value);
}

/** 把字体偏好写到根节点；CSS 只对 .bubble-text 生效，界面其余区域保持当前字体。 */
export function applyChatFont(font: ChatFontId | null | undefined): void {
  const root = document.documentElement;
  if (isChatFontId(font) && font !== 'default') root.dataset.chatFont = font;
  else delete root.dataset.chatFont;
}

/** 把字号偏好写到根节点；CSS 只对 .bubble-text 生效，界面其余区域保持当前字号。 */
export function applyChatFontSize(size: ChatFontSize | null | undefined): void {
  const root = document.documentElement;
  root.style.setProperty(
    '--chat-bubble-font-size',
    isChatFontSize(size) && size !== DEFAULT_CHAT_FONT_SIZE ? `${size}px` : '',
  );
}
