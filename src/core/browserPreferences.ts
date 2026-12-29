import type {
  AppLanguage,
  AtmosphereEffectId,
  ChatFontId,
  ChatFontSize,
  ThemeModeId,
  ThemePaletteId,
} from '../types/models';
import { DEFAULT_CHAT_FONT_SIZE, isChatFontId, isChatFontSize } from '../theme/chatFont.ts';
import { isThemePaletteId } from '../theme/theme.ts';

const BROWSER_UI_PREFERENCES_KEY = 'th-browser-ui-preferences';

export interface BrowserUiPreferences {
  language: AppLanguage;
  themeMode: ThemeModeId;
  themePalette: ThemePaletteId;
  atmosphereEffect: AtmosphereEffectId;
  chatFont: ChatFontId;
  chatFontSize: ChatFontSize;
}

export const DEFAULT_BROWSER_UI_PREFERENCES: BrowserUiPreferences = {
  language: null,
  themeMode: 'system',
  themePalette: 'modern',
  atmosphereEffect: 'off',
  chatFont: 'songti',
  chatFontSize: DEFAULT_CHAT_FONT_SIZE,
};

export function hasBrowserUiPreferences(): boolean {
  try {
    return localStorage.getItem(BROWSER_UI_PREFERENCES_KEY) != null;
  } catch {
    return false;
  }
}

export function parseBrowserUiPreferences(value: string | null | undefined): BrowserUiPreferences | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    const preferences = parsed as Partial<BrowserUiPreferences>;
    return {
      language: preferences.language === 'zh-CN' || preferences.language === 'zh-TW' || preferences.language === 'en' ? preferences.language : null,
      themeMode: preferences.themeMode === 'light' || preferences.themeMode === 'dark' || preferences.themeMode === 'system' ? preferences.themeMode : 'system',
      themePalette: isThemePaletteId(preferences.themePalette) ? preferences.themePalette : 'modern',
      atmosphereEffect: preferences.atmosphereEffect === 'snow' ? 'snow' : 'off',
      // 早期版本的独立「黑体」选项保留为显式黑体；缺失或非法的值使用新的默认宋体。
      chatFont: (preferences.chatFont as string | undefined) === 'heiti'
        ? 'default'
        : isChatFontId(preferences.chatFont) ? preferences.chatFont : 'songti',
      chatFontSize: isChatFontSize(preferences.chatFontSize) ? preferences.chatFontSize : DEFAULT_CHAT_FONT_SIZE,
    };
  } catch {
    return null;
  }
}

export function readBrowserUiPreferences(): BrowserUiPreferences {
  try {
    return parseBrowserUiPreferences(localStorage.getItem(BROWSER_UI_PREFERENCES_KEY)) ?? DEFAULT_BROWSER_UI_PREFERENCES;
  } catch {
    return DEFAULT_BROWSER_UI_PREFERENCES;
  }
}

export function saveBrowserUiPreferences(preferences: Partial<BrowserUiPreferences>): BrowserUiPreferences {
  const next = { ...readBrowserUiPreferences(), ...preferences };
  try {
    localStorage.setItem(BROWSER_UI_PREFERENCES_KEY, JSON.stringify(next));
  } catch {
    // Private browsing and blocked storage keep the current-page preference only.
  }
  return next;
}
