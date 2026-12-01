import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

// 内置角色（酒馆老板）只有技能可调：名称/人设/开场白/头像/知识库都是只读内置内容。
// persistence 服务用内存字典模拟，只覆盖本用例需要的记录接口。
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

const { db, initDatabase, localizeBuiltinNpc, BUILTIN_NPC_AVATAR_URL } =
  await vite.ssrLoadModule('/src/db/database.ts');
const { executeToolCall } = await vite.ssrLoadModule('/src/core/tools/toolExecutor.ts');
const { ALL_BUILTIN_TOOL_NAMES } = await vite.ssrLoadModule('/src/core/toolDefinitions.ts');

after(async () => {
  db.close();
  globalThis.fetch = originalFetch;
  await vite.close();
});

async function keeper() {
  const npc = await db.npcs.filter((n) => n.isTavernKeeper === true).first();
  assert.ok(npc?.id != null, 'built-in Tavern Keeper must be seeded');
  return npc;
}

test('built-in character is seeded with the fixed avatar', async () => {
  await initDatabase();
  const npc = await keeper();
  assert.equal(npc.isBuiltIn, true);
  assert.equal(npc.avatarDataUrl, BUILTIN_NPC_AVATAR_URL);
  assert.deepEqual(npc.alternateGreetings ?? [], []);
  assert.equal(npc.characterBook, undefined);
});

test('built-in character rejects every write except skills', async () => {
  const npc = await keeper();

  for (const changes of [
    { prompt: 'tampered' },
    { greeting: 'tampered' },
    { alternateGreetings: ['tampered'] },
    { avatarDataUrl: 'data:image/png;base64,AAAA' },
    { characterBook: '{"entries":[]}' },
    { name: 'Renamed' },
  ]) {
    await assert.rejects(() => db.npcs.update(npc.id, changes), /read-only/);
  }
  await assert.rejects(() => db.npcs.put({ ...npc, prompt: 'tampered' }), /read-only/);
  await assert.rejects(
    () => db.npcs.put({ ...npc, isBuiltIn: false, prompt: 'tampered' }),
    /read-only/,
    'put must not bypass protection by dropping isBuiltIn',
  );
  await assert.rejects(() => db.npcs.delete(npc.id), /cannot be deleted/);
  await assert.rejects(
    () => db.npcs.add({ name: 'Forged keeper', prompt: '', greeting: '', avatarColorOrdinal: 0, enabledToolNames: [], isBuiltIn: true, createdAt: Date.now() }),
    /read-only/,
    'a new built-in character must not be forged',
  );

  const stored = await db.npcs.get(npc.id);
  assert.equal(stored.prompt, npc.prompt);
  assert.equal(stored.greeting, npc.greeting);
  assert.equal(stored.avatarDataUrl, BUILTIN_NPC_AVATAR_URL);

  // 技能是唯一允许的改动，但内置技能不能停用
  await assert.rejects(
    () => db.npcs.update(npc.id, { enabledToolNames: ['roll_dice'] }),
    /built-in skills cannot be disabled/,
  );
  const withCustom = [...ALL_BUILTIN_TOOL_NAMES, 'my_custom_skill'];
  await db.npcs.update(npc.id, { enabledToolNames: withCustom });
  assert.deepEqual((await db.npcs.get(npc.id)).enabledToolNames, withCustom);
});

test('startup sync rewrites legacy custom content', async () => {
  const npc = await keeper();
  // 模拟旧版本留下的自定义内容（绕过数据层直接写服务端记录）
  records.set(`npcs:${npc.id}`, {
    ...npc,
    prompt: 'legacy custom persona',
    greeting: 'legacy greeting',
    alternateGreetings: ['legacy alt'],
    characterBook: '{"entries":[]}',
    avatarDataUrl: 'data:image/png;base64,AAAA',
  });

  await localizeBuiltinNpc();

  const stored = await db.npcs.get(npc.id);
  assert.notEqual(stored.prompt, 'legacy custom persona');
  assert.notEqual(stored.greeting, 'legacy greeting');
  assert.deepEqual(stored.alternateGreetings ?? [], []);
  assert.equal(stored.characterBook, undefined);
  assert.equal(stored.avatarDataUrl, BUILTIN_NPC_AVATAR_URL);
});

test('update_character only allows skill changes on the built-in character', async () => {
  const npc = await keeper();
  const ctx = { sessionId: 1, npcId: null, requestConfirmation: async () => true };

  for (const args of [
    { prompt: 'tampered' },
    { greeting: 'tampered' },
    { alternate_greetings: ['tampered'] },
    { avatar_path: null },
    { new_name: 'Renamed' },
  ]) {
    const result = await executeToolCall('update_character', JSON.stringify({ name: npc.name, ...args }), ctx);
    assert.match(result, /^ERROR: Built-in character .* read-only except for skills/);
  }

  // 内置技能不可停用（忽略该请求，不报错也不生效）
  const disabled = await executeToolCall('update_character', JSON.stringify({ name: npc.name, disable_skills: ['roll_dice'] }), ctx);
  assert.match(disabled, /^OK: Updated character/);
  assert.ok((await db.npcs.get(npc.id)).enabledToolNames.includes('roll_dice'));

  // 自定义技能可以开关
  await db.tools.add({
    name: 'my_custom_skill', isBuiltIn: false, origin: 'custom',
    jsonContent: JSON.stringify({ type: 'function', function: { name: 'my_custom_skill', description: 'x', parameters: { type: 'object', properties: {} } } }),
    createdAt: Date.now(),
  });
  const enabled = await executeToolCall('update_character', JSON.stringify({ name: npc.name, enable_skills: ['my_custom_skill'] }), ctx);
  assert.match(enabled, /^OK: Updated character/);
  assert.ok((await db.npcs.get(npc.id)).enabledToolNames.includes('my_custom_skill'));

  const removed = await executeToolCall('update_character', JSON.stringify({ name: npc.name, disable_skills: ['my_custom_skill'] }), ctx);
  assert.match(removed, /^OK: Updated character/);
  assert.ok(!(await db.npcs.get(npc.id)).enabledToolNames.includes('my_custom_skill'));
  for (const name of ALL_BUILTIN_TOOL_NAMES) {
    assert.ok((await db.npcs.get(npc.id)).enabledToolNames.includes(name));
  }

  // 删除自定义技能时的引用清理也必须通过只读保护（内置技能保留）
  await executeToolCall('update_character', JSON.stringify({ name: npc.name, enable_skills: ['my_custom_skill'] }), ctx);
  const deleted = await executeToolCall('delete_skill', JSON.stringify({ name: 'my_custom_skill' }), ctx);
  assert.match(deleted, /^OK: Deleted skill/);
  const afterDelete = await db.npcs.get(npc.id);
  assert.ok(!afterDelete.enabledToolNames.includes('my_custom_skill'));
  for (const name of ALL_BUILTIN_TOOL_NAMES) {
    assert.ok(afterDelete.enabledToolNames.includes(name), `${name} must stay enabled`);
  }

  const stored = await db.npcs.get(npc.id);
  assert.equal(stored.prompt, npc.prompt);
  assert.equal(stored.greeting, npc.greeting);
});

test('built-in skills are restored on startup and custom skills persist', async () => {
  const npc = await keeper();
  // 模拟旧数据：内置技能缺失、自定义技能已启用
  records.set(`npcs:${npc.id}`, {
    ...npc,
    enabledToolNames: ['my_custom_skill'],
  });

  await initDatabase();

  const restored = await db.npcs.get(npc.id);
  for (const name of ALL_BUILTIN_TOOL_NAMES) {
    assert.ok(restored.enabledToolNames.includes(name), `${name} must be re-enabled`);
  }
  assert.ok(restored.enabledToolNames.includes('my_custom_skill'), 'custom skill stays enabled');
});

test('custom characters stay fully editable', async () => {
  const id = await db.npcs.add({
    name: 'Custom', prompt: 'a', greeting: 'hi', avatarColorOrdinal: 0,
    enabledToolNames: [], isBuiltIn: false, createdAt: Date.now(),
  });
  await db.npcs.update(id, { prompt: 'b', greeting: 'hello', avatarDataUrl: 'data:image/png;base64,AAAA', name: 'Custom 2' });
  const stored = await db.npcs.get(id);
  assert.equal(stored.prompt, 'b');
  assert.equal(stored.greeting, 'hello');
  assert.equal(stored.name, 'Custom 2');
  await db.npcs.delete(id);
  assert.equal(await db.npcs.get(id), undefined);
});
