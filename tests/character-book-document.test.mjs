import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  configFile: false,
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true },
});
after(() => vite.close());

const {
  characterBookEntryEnabled,
  characterBookEntryKeywords,
  characterBookEntryOrder,
  characterBookEntryTitle,
  characterBookEntryTitleField,
  characterBookKeywordField,
  createCharacterBookEntry,
  parseCharacterBookDocument,
  patchCharacterBookEntry,
  prependCharacterBookEntry,
  removeCharacterBookEntry,
  setCharacterBookEntriesEnabled,
  splitKeywordText,
} = await vite.ssrLoadModule('/src/core/characterBookDocument.ts');
const { characterBookEntryStats } = await vite.ssrLoadModule('/src/core/characterBook.ts');

test('parses empty, invalid, unsupported and valid knowledge bases', () => {
  assert.deepEqual(parseCharacterBookDocument('   '), { status: 'empty' });

  const invalid = parseCharacterBookDocument('{\n  "entries": [\n}');
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.line, 3);

  assert.equal(parseCharacterBookDocument('[]').status, 'unsupported');
  assert.equal(parseCharacterBookDocument('{"entries":{"0":{"content":"x"}}}').status, 'unsupported');

  const ok = parseCharacterBookDocument('{"scan_depth":2,"entries":[{"content":"x"}]}');
  assert.equal(ok.status, 'ok');
  assert.equal(ok.entries.length, 1);
  assert.equal(ok.book.scan_depth, 2);

  const noEntries = parseCharacterBookDocument('{"scan_depth":2}');
  assert.equal(noEntries.status, 'ok');
  assert.deepEqual(noEntries.entries, []);
});

test('reads friendly entry fields the same way recruiting does', () => {
  assert.equal(characterBookEntryTitle({ name: 'Capital', comment: 'ignored' }), 'Capital');
  assert.equal(characterBookEntryTitle({ name: ' ', comment: 'Comment title' }), 'Comment title');
  assert.equal(characterBookEntryTitle({}, 'Entry 3'), 'Entry 3');

  assert.equal(characterBookEntryTitleField({ name: 'Capital' }), 'name');
  assert.equal(characterBookEntryTitleField({ name: '', comment: 'Comment title' }), 'comment');

  assert.deepEqual(characterBookEntryKeywords({ keys: [' capital ', '', 'guard'] }), ['capital', 'guard']);
  assert.deepEqual(characterBookEntryKeywords({ key: ['legacy'] }), ['legacy']);
  assert.deepEqual(characterBookEntryKeywords({ keys: ['a'], key: ['b'] }), ['a']);
  assert.equal(characterBookKeywordField({ key: ['legacy'] }), 'key');
  assert.equal(characterBookKeywordField({ keys: [] }), 'keys');

  assert.deepEqual(splitKeywordText('王都，帝国\n首都, 王都'), ['王都', '帝国', '首都']);

  assert.equal(characterBookEntryEnabled({}), true);
  assert.equal(characterBookEntryEnabled({ enabled: false }), false);
  assert.equal(characterBookEntryOrder({ priority: 5, insertion_order: 1 }), 5);
  assert.equal(characterBookEntryOrder({ insertion_order: 1 }), 1);
  assert.equal(characterBookEntryOrder({}), 0);
});

test('patching an entry keeps unknown fields and top-level parameters', () => {
  const source = JSON.stringify({
    scan_depth: 6,
    token_budget: 900,
    recursive_scanning: true,
    extensions: { custom: { keep: true } },
    entries: [
      { name: 'Capital', keys: ['capital'], content: 'Old', enabled: true, extensions: { x: 1 }, position: 'after_char', id: 7 },
      { name: 'Guard', keys: ['guard'], content: 'Keep me', enabled: true },
    ],
  }, null, 2);

  const patched = patchCharacterBookEntry(source, 0, { content: 'New', enabled: false, keys: ['city'] });
  assert.ok(patched);
  const book = JSON.parse(patched);
  assert.equal(book.scan_depth, 6);
  assert.equal(book.token_budget, 900);
  assert.equal(book.recursive_scanning, true);
  assert.deepEqual(book.extensions, { custom: { keep: true } });
  assert.deepEqual(book.entries[0], {
    name: 'Capital',
    keys: ['city'],
    content: 'New',
    enabled: false,
    extensions: { x: 1 },
    position: 'after_char',
    id: 7,
  });
  assert.deepEqual(book.entries[1], { name: 'Guard', keys: ['guard'], content: 'Keep me', enabled: true });

  assert.equal(patchCharacterBookEntry('{invalid', 0, { content: 'x' }), null);
  assert.equal(patchCharacterBookEntry(source, 5, { content: 'x' }), null);
});

test('bulk enable/disable only touches valid entries and updates stats', () => {
  const source = JSON.stringify({
    entries: [
      { name: 'A', keys: ['a'], content: 'one', enabled: true },
      null,
      { name: 'B', keys: ['b'], content: 'two', enabled: false },
    ],
  });
  const disabled = setCharacterBookEntriesEnabled(source, false);
  const disabledBook = JSON.parse(disabled);
  assert.equal(disabledBook.entries[0].enabled, false);
  assert.equal(disabledBook.entries[1], null);
  assert.equal(disabledBook.entries[2].enabled, false);
  assert.deepEqual(characterBookEntryStats(disabled), { total: 2, enabled: 0 });

  const enabled = setCharacterBookEntriesEnabled(disabled, true);
  assert.deepEqual(characterBookEntryStats(enabled), { total: 2, enabled: 2 });
  // 非法条目原样保留
  assert.equal(JSON.parse(enabled).entries[1], null);
});

test('prepends a default entry without losing the existing book', () => {
  const fresh = prependCharacterBookEntry('');
  assert.ok(fresh);
  const freshBook = JSON.parse(fresh);
  assert.equal(freshBook.entries.length, 1);
  assert.equal(freshBook.entries[0].enabled, true);
  assert.deepEqual(freshBook.entries[0].keys, []);
  assert.equal(freshBook.entries[0].content, '');

  const source = JSON.stringify({
    scan_depth: 3,
    entries: [
      { name: 'A', keys: ['a'], content: 'one', id: 4, insertion_order: 10 },
      { name: 'B', keys: ['b'], content: 'two' },
    ],
  });
  const prepended = prependCharacterBookEntry(source);
  const book = JSON.parse(prepended);
  assert.equal(book.scan_depth, 3);
  assert.equal(book.entries.length, 3);
  assert.equal(book.entries[0].enabled, true);
  assert.equal(book.entries[0].insertion_order, 11);
  assert.equal(book.entries[0].id, 5);
  assert.deepEqual(book.entries.slice(1).map((entry) => entry.name), ['A', 'B']);
  assert.equal(prependCharacterBookEntry('{bad'), null);

  const created = createCharacterBookEntry([]);
  assert.equal(created.insertion_order, 0);
});

test('removes the chosen entry and keeps everything else intact', () => {
  const source = JSON.stringify({
    scan_depth: 2,
    entries: [
      { name: 'A', content: 'one' },
      { name: 'B', content: 'two' },
    ],
  });
  const removed = removeCharacterBookEntry(source, 0);
  const book = JSON.parse(removed);
  assert.equal(book.scan_depth, 2);
  assert.deepEqual(book.entries.map((entry) => entry.name), ['B']);
  assert.equal(removeCharacterBookEntry(source, 9), null);
  assert.equal(removeCharacterBookEntry('{bad', 0), null);
});
