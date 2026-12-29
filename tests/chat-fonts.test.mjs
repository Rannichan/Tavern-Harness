import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const css = readFileSync(fileURLToPath(new URL('../src/theme/chatFonts.css', import.meta.url)), 'utf8');
const chatCss = readFileSync(fileURLToPath(new URL('../src/theme/chat.css', import.meta.url)), 'utf8');

test('each chat font has a bundled fallback family', () => {
  assert.match(chatCss, /data-chat-font='songti'[^}]*'Tavern Songti'/s);
  assert.match(chatCss, /data-chat-font='kaiti'[^}]*'Tavern Kaiti'/s);
  assert.match(chatCss, /data-chat-font='fangsong'[^}]*'Tavern Fangsong'/s);
});

test('chat bubble font size is scoped to bubble body text only', () => {
  assert.match(chatCss, /\.bubble-text\s*\{[^}]*font-size:\s*var\(--chat-bubble-font-size/s);
});

test('bundled fallback font files referenced by the stylesheet exist', () => {
  const urls = [...css.matchAll(/url\(['"]?([^'")]+\.woff2)['"]?\)/g)].map((match) => match[1]);
  assert.ok(urls.length > 0);
  for (const url of urls) {
    assert.ok(url.startsWith('/fonts/chat/'), `unexpected font URL: ${url}`);
    assert.ok(
      existsSync(fileURLToPath(new URL(`../public${url}`, import.meta.url))),
      `missing bundled font: ${url}`,
    );
  }
});
