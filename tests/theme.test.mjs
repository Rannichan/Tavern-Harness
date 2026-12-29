import assert from 'node:assert/strict';
import test from 'node:test';
import { THEME_PALETTES, applyTheme, isThemePaletteId } from '../src/theme/theme.ts';
import {
  CHAT_FONTS,
  CHAT_FONT_SIZES,
  DEFAULT_CHAT_FONT_SIZE,
  applyChatFont,
  applyChatFontSize,
  isChatFontId,
  isChatFontSize,
} from '../src/theme/chatFont.ts';

function installDocumentMock() {
  const previousDocument = globalThis.document;
  const styles = new Map();
  const meta = { content: '', setAttribute(name, value) { if (name === 'content') this.content = value; } };
  const root = {
    dataset: {},
    style: {
      colorScheme: '',
      backgroundColor: '',
      setProperty(name, value) { styles.set(name, value); },
      removeProperty(name) { styles.delete(name); },
    },
  };
  globalThis.document = { documentElement: root, querySelector() { return meta; } };
  return {
    styles,
    meta,
    root,
    restore() { globalThis.document = previousDocument; },
  };
}

test('theme palette registry keeps the original palettes and the modern theme', () => {
  assert.deepEqual(THEME_PALETTES, ['amber', 'jade', 'rose', 'indigo', 'modern']);
  assert.equal(isThemePaletteId('modern'), true);
  assert.equal(isThemePaletteId('spring-festival'), false);
  assert.equal(isThemePaletteId('christmas'), false);
  assert.equal(isThemePaletteId('blue'), false);
  assert.equal(isThemePaletteId(null), false);
});

test('modern theme applies a neutral base with the Apple blue accent', () => {
  const mock = installDocumentMock();
  try {
    applyTheme('light', 'modern');
    assert.equal(mock.root.dataset.theme, 'light');
    assert.equal(mock.root.dataset.palette, 'modern');
    assert.equal(mock.styles.get('--bg'), '#F5F5F7');
    assert.equal(mock.styles.get('--surface'), '#FFFFFF');
    assert.equal(mock.styles.get('--surface-2'), '#F2F2F4');
    assert.equal(mock.styles.get('--primary'), '#0066CC');
    assert.equal(mock.styles.get('--border'), 'rgba(0,0,0,0.12)');
    assert.equal(mock.meta.content, '#F5F5F7');
  } finally {
    mock.restore();
  }
});

test('the theme defaults to the modern palette', () => {
  const mock = installDocumentMock();
  try {
    applyTheme('light');
    assert.equal(mock.root.dataset.palette, 'modern');
    assert.equal(mock.styles.get('--bg'), '#F5F5F7');
  } finally {
    mock.restore();
  }
});

test('chat bubble font choices include default and the main Chinese typefaces', () => {
  assert.deepEqual(CHAT_FONTS, ['songti', 'kaiti', 'fangsong', 'default']);
  assert.equal(isChatFontId('songti'), true);
  assert.equal(isChatFontId('kaiti'), true);
  assert.equal(isChatFontId('heiti'), false);
  assert.equal(isChatFontId('comic-sans'), false);
  assert.equal(isChatFontId(null), false);
});

test('applying the chat bubble font only sets the root font attribute for non-default choices', () => {
  const mock = installDocumentMock();
  try {
    applyChatFont('kaiti');
    assert.equal(mock.root.dataset.chatFont, 'kaiti');
    applyChatFont('default');
    assert.equal(mock.root.dataset.chatFont, undefined);
    applyChatFont('fangsong');
    assert.equal(mock.root.dataset.chatFont, 'fangsong');
    applyChatFont('unknown');
    assert.equal(mock.root.dataset.chatFont, undefined);
  } finally {
    mock.restore();
  }
});

test('chat bubble font size choices include the default and preserve matching sizes', () => {
  assert.deepEqual(CHAT_FONT_SIZES, [12, 13, 14, 15, 16, 18, 20]);
  assert.equal(DEFAULT_CHAT_FONT_SIZE, 14);
  assert.equal(isChatFontSize(14), true);
  assert.equal(isChatFontSize(20), true);
  assert.equal(isChatFontSize(17), false);
  assert.equal(isChatFontSize('14'), false);
  assert.equal(isChatFontSize(null), false);
});

test('applying the chat bubble font size only sets the root variable for non-default choices', () => {
  const mock = installDocumentMock();
  try {
    applyChatFontSize(16);
    assert.equal(mock.styles.get('--chat-bubble-font-size'), '16px');
    applyChatFontSize(DEFAULT_CHAT_FONT_SIZE);
    assert.equal(mock.styles.get('--chat-bubble-font-size'), '');
    applyChatFontSize(20);
    assert.equal(mock.styles.get('--chat-bubble-font-size'), '20px');
    applyChatFontSize(99);
    assert.equal(mock.styles.get('--chat-bubble-font-size'), '');
  } finally {
    mock.restore();
  }
});
