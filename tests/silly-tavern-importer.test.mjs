import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const { parseSillyTavernCardJson, createTavernHarnessCharacterFile } = await vite.ssrLoadModule('/src/core/sillyTavernImporter.ts');

const cardData = {
  name: 'JSON Character',
  description: 'Description with {{char}}.',
  personality: 'Curious',
  scenario: 'A tavern',
  first_mes: 'Hello from {{char}}.',
  alternate_greetings: ['Second hello', 'Hello from {{char}}.'],
  character_book: { entries: [{ keys: ['tavern'], content: 'Tavern lore.' }] },
  assets: [{ type: 'icon', uri: 'data:image/png;base64,AA==' }],
};

test('imports v2 JSON cards with the same normalized fields as PNG cards', () => {
  const parsed = parseSillyTavernCardJson(JSON.stringify({
    spec: 'chara_card_v2', spec_version: '2.0', data: cardData,
  }));

  assert.equal(parsed.version, 'v2');
  assert.equal(parsed.character.name, 'JSON Character');
  assert.match(parsed.character.prompt, /Description with JSON Character\./);
  assert.equal(parsed.character.greeting, 'Hello from JSON Character.');
  assert.deepEqual(parsed.character.alternateGreetings, ['Second hello']);
  assert.deepEqual(JSON.parse(parsed.character.characterBook), cardData.character_book);
  assert.equal(parsed.character.avatarDataUrl, 'data:image/png;base64,AA==');
});

test('imports v3 JSON cards with top-level fields', () => {
  const parsed = parseSillyTavernCardJson(JSON.stringify({
    spec: 'chara_card_v3', spec_version: '3.0', ...cardData,
  }));

  assert.equal(parsed.version, 'v3');
  assert.equal(parsed.character.name, 'JSON Character');
  assert.equal(parsed.character.greeting, 'Hello from JSON Character.');
});

test('rejects invalid JSON and unrelated JSON objects', () => {
  assert.throws(() => parseSillyTavernCardJson('{invalid'), /不是合法的 JSON 文件/);
  assert.throws(() => parseSillyTavernCardJson('{"foo":"bar"}'), /未找到角色卡数据/);
});

test('round-trips Tavern Harness character share files', () => {
  const payload = createTavernHarnessCharacterFile({
    id: 42,
    name: 'Shared Character',
    prompt: 'Shared prompt.',
    greeting: 'Hello!',
    characterBook: '{"entries":[]}',
    alternateGreetings: ['Second hello'],
    avatarColorOrdinal: 3,
    avatarDataUrl: 'data:image/png;base64,AA==',
    enabledToolNames: ['roll_dice'],
    isBuiltIn: true,
    isTavernKeeper: true,
    createdAt: 123,
  });

  assert.equal(payload.format, 'tavern-harness-character');
  assert.equal('id' in payload.character, false);
  assert.equal('isBuiltIn' in payload.character, false);
  assert.equal('isTavernKeeper' in payload.character, false);

  const parsed = parseSillyTavernCardJson(JSON.stringify(payload));
  assert.equal(parsed.version, 'Tavern Harness');
  assert.equal(parsed.character.name, 'Shared Character');
  assert.equal(parsed.character.prompt, 'Shared prompt.');
  assert.equal(parsed.character.greeting, 'Hello!');
  assert.deepEqual(parsed.character.alternateGreetings, ['Second hello']);
  assert.equal(parsed.character.characterBook, '{"entries":[]}');
  assert.deepEqual(parsed.character.enabledToolNames, ['roll_dice']);
  assert.equal(parsed.character.avatarDataUrl, 'data:image/png;base64,AA==');
  assert.equal(parsed.character.isBuiltIn, false);
});
