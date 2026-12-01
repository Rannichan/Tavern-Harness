import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

// 内置世界书必须只读：除内置内容同步外，任何写入（改名、改正文、删除）都应被拒绝。
// persistence 服务用内存字典模拟，只覆盖内置世界书相关的记录接口。
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};
globalThis.window = {
  location: { origin: 'http://localhost:5173' },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  setInterval,
  clearInterval,
  setTimeout,
  clearTimeout,
};
globalThis.document = {
  documentElement: { dataset: {}, style: { setProperty() {} } },
  querySelector: () => null,
};

const records = new Map();
const recordSequences = new Map();
const originalFetch = globalThis.fetch;

function jsonResponse(body) {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}

function matchingRecords(collection, predicate) {
  const prefix = `${collection}:`;
  return [...records].filter(([key, value]) => key.startsWith(prefix) && predicate(value)).map(([, value]) => ({ value }));
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input), 'http://localhost');
  const path = url.pathname.replace(/^\/api-v3/, '');
  const payload = init.body ? JSON.parse(init.body) : {};
  if (path.startsWith('/lock/')) return jsonResponse({ ok: true, lock: { writable: true, held: false } });
  const collection = payload.collection;
  const recordKey = `${collection}:${payload.key}`;
  if (path === '/records/list') return jsonResponse({ ok: true, records: matchingRecords(collection, () => true) });
  if (path === '/records/list-by-field') {
    return jsonResponse({ ok: true, records: matchingRecords(collection, (value) => value?.[payload.field] === payload.value) });
  }
  if (path === '/records/get') {
    return jsonResponse({ ok: true, record: records.has(recordKey) ? { key: payload.key, value: records.get(recordKey) } : null });
  }
  if (path === '/records/allocate-id') {
    const id = recordSequences.get(collection) ?? 1;
    recordSequences.set(collection, id + 1);
    return jsonResponse({ ok: true, id });
  }
  if (path === '/records/put') {
    records.set(recordKey, payload.value);
    return jsonResponse({ ok: true });
  }
  if (path === '/records/delete') {
    records.delete(recordKey);
    return jsonResponse({ ok: true });
  }
  if (path === '/records/clear') {
    for (const key of [...records.keys()]) if (key.startsWith(`${collection}:`)) records.delete(key);
    return jsonResponse({ ok: true });
  }
  throw new Error(`Unexpected persistence request: ${path}`);
};

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  configFile: false,
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true },
});

const { db, initDatabase, localizeBuiltinTavernHandbook, BUILTIN_TAVERN_HANDBOOK_CONTENT } =
  await vite.ssrLoadModule('/src/db/database.ts');
const { executeToolCall } = await vite.ssrLoadModule('/src/core/tools/toolExecutor.ts');

after(async () => {
  db.close();
  globalThis.fetch = originalFetch;
  await vite.close();
});

async function builtinBook() {
  const book = await db.worldBooks.filter((b) => b.isBuiltIn === true).first();
  assert.ok(book?.id != null, 'built-in Lorebook must be seeded');
  return book;
}

test('built-in Lorebook rejects every direct write', async () => {
  await initDatabase();
  const book = await builtinBook();
  assert.equal(book.content, BUILTIN_TAVERN_HANDBOOK_CONTENT);

  await assert.rejects(() => db.worldBooks.update(book.id, { content: 'tampered' }), /read-only/);
  await assert.rejects(() => db.worldBooks.update(book.id, { name: 'Renamed' }), /read-only/);
  await assert.rejects(() => db.worldBooks.put({ ...book, content: 'tampered' }), /read-only/);
  await assert.rejects(
    () => db.worldBooks.put({ ...book, isBuiltIn: false, content: 'tampered' }),
    /read-only/,
    'put must not bypass protection by dropping isBuiltIn',
  );
  await assert.rejects(() => db.worldBooks.delete(book.id), /read-only/);
  await assert.rejects(
    () => db.worldBooks.bulkUpdate([{ key: book.id, changes: { content: 'tampered' } }]),
    /read-only/,
  );

  const stored = await db.worldBooks.get(book.id);
  assert.equal(stored.content, BUILTIN_TAVERN_HANDBOOK_CONTENT, 'content must survive rejected writes');
  assert.equal(stored.name, book.name, 'name must survive rejected writes');

  // 内置内容同步本身仍然可用（升级 / 切换语言时覆盖回内置版本）
  await localizeBuiltinTavernHandbook();
  assert.equal((await db.worldBooks.get(book.id)).content, BUILTIN_TAVERN_HANDBOOK_CONTENT);
});

test('Lorebook tools refuse to modify the built-in Lorebook', async () => {
  await initDatabase();
  const book = await builtinBook();
  const ctx = { sessionId: 1, npcId: null, requestConfirmation: async () => true };

  const updated = await executeToolCall('update_lorebook', JSON.stringify({ name: book.name, content: 'tampered' }), ctx);
  assert.match(updated, /^ERROR: Built-in Lorebook .* is read-only/);

  const renamed = await executeToolCall('update_lorebook', JSON.stringify({ name: book.name, new_name: 'Renamed' }), ctx);
  assert.match(renamed, /^ERROR: Built-in Lorebook .* is read-only/);

  const deleted = await executeToolCall('delete_lorebook', JSON.stringify({ name: book.name }), ctx);
  assert.match(deleted, /^ERROR: Built-in Lorebook .* cannot be deleted/);

  const created = await executeToolCall('create_lorebook', JSON.stringify({ name: book.name, content: 'x' }), ctx);
  assert.match(created, /^ERROR: Lorebook .* already exists/);

  assert.equal((await db.worldBooks.get(book.id)).content, BUILTIN_TAVERN_HANDBOOK_CONTENT);
});

test('custom Lorebooks stay editable', async () => {
  const id = await db.worldBooks.add({ name: 'Custom', content: 'a', imageUri: null, createdAt: Date.now() });
  await db.worldBooks.update(id, { content: 'b' });
  assert.equal((await db.worldBooks.get(id)).content, 'b');
  await db.worldBooks.delete(id);
  assert.equal(await db.worldBooks.get(id), undefined);
});
