import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

// 侧边栏「导入」是游戏导入入口；误选角色卡 / 世界书 / 工具文件时，
// 必须抛出能指明正确入口的类型（UI 据此提示去角色工坊对应页签）。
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

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const { detectForeignArchive, ForeignArchiveError, importGameplay } = await vite.ssrLoadModule('/src/core/gameplay.ts');

const tavernHarnessCharacter = {
  format: 'tavern-harness-character',
  version: 1,
  character: { name: '大肥鱼', prompt: '…' },
};
const tavernHarnessWorldBook = {
  format: 'tavern-harness-world-book',
  version: 1,
  worldBook: { name: '学园都市', content: '', characterBook: '{}' },
};
const tavernHarnessToolRecord = {
  format: 'tavern-harness-tool',
  version: 1,
  toolRecord: { name: 'roll_dice', jsonContent: '{}', executionJson: null },
};
const legacyToolRecordArchive = {
  format: 'tavern-harness-skill',
  version: 1,
  skill: { name: 'roll_dice', jsonContent: '{}', executionJson: null },
};
const sillyTavernCharacter = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Kafka', description: '…' } };
const sillyTavernWorldInfo = { entries: { '0': { keys: ['city'], content: '学园都市' } } };
const openAiTool = {
  type: 'function',
  function: { name: 'roll_dice', description: 'Roll dice.', parameters: { type: 'object', properties: {} } },
};

test('detects Tavern Harness share files by format', () => {
  assert.equal(detectForeignArchive(tavernHarnessCharacter), 'character');
  assert.equal(detectForeignArchive(tavernHarnessWorldBook), 'worldbook');
  assert.equal(detectForeignArchive(tavernHarnessToolRecord), 'toolRecord');
  assert.equal(detectForeignArchive(legacyToolRecordArchive), 'toolRecord');
});

test('detects SillyTavern character cards and world info', () => {
  assert.equal(detectForeignArchive(sillyTavernCharacter), 'character');
  assert.equal(detectForeignArchive({ name: 'Kafka', first_mes: 'Hi' }), 'character');
  assert.equal(detectForeignArchive(sillyTavernWorldInfo), 'worldbook');
});

test('detects OpenAI tool definitions as tool cards', () => {
  assert.equal(detectForeignArchive(openAiTool), 'toolRecord');
  assert.equal(detectForeignArchive({ name: 'roll_dice', description: 'Roll dice.', parameters: { type: 'object' } }), 'toolRecord');
});

test('ignores gameplay files and unrecognized JSON', () => {
  assert.equal(detectForeignArchive({ format: 'tavern-harness-gameplay', session: { mode: 'STANDARD' } }), null);
  assert.equal(detectForeignArchive({ hello: 'world' }), null);
  assert.equal(detectForeignArchive(null), null);
});

test('importing a character card reports where it belongs', async () => {
  await assert.rejects(
    () => importGameplay(tavernHarnessCharacter),
    (error) => error instanceof ForeignArchiveError && error.kind === 'character'
  );
  await assert.rejects(
    () => importGameplay(sillyTavernWorldInfo),
    (error) => error instanceof ForeignArchiveError && error.kind === 'worldbook'
  );
  await assert.rejects(
    () => importGameplay(openAiTool),
    (error) => error instanceof ForeignArchiveError && error.kind === 'toolRecord'
  );
});

test('a gameplay file without session info keeps the plain validation error', async () => {
  await assert.rejects(
    () => importGameplay({ format: 'tavern-harness-gameplay' }),
    (error) => !(error instanceof ForeignArchiveError) && /会话信息/.test(error.message)
  );
});
