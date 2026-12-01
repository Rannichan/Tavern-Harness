import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const {
  createTavernHarnessSkillFile,
  parseSkillArchiveJson,
} = await vite.ssrLoadModule('/src/core/skillArchive.ts');

const tool = {
  id: 9,
  name: 'roll_dice',
  jsonContent: JSON.stringify({
    type: 'function',
    function: {
      name: 'roll_dice',
      description: 'Roll dice.',
      parameters: { type: 'object', properties: { sides: { type: 'number' } } },
    },
  }),
  executionJson: JSON.stringify({ type: 'template', template: '{{sides}}' }),
  isBuiltIn: true,
  origin: 'builtin',
  createdAt: 1,
  displayOrder: 2,
};

test('round-trips Tavern Harness skill share files', () => {
  const payload = createTavernHarnessSkillFile(tool);
  assert.equal(payload.format, 'tavern-harness-skill');
  assert.equal(payload.skill.name, 'roll_dice');
  assert.equal('id' in payload.skill, false);

  const parsed = parseSkillArchiveJson(JSON.stringify(payload));
  assert.equal(parsed.name, 'roll_dice');
  assert.equal(parsed.isBuiltIn, false);
  assert.equal(parsed.origin, 'imported');
  assert.equal(parsed.executionJson, tool.executionJson);
  const definition = JSON.parse(parsed.jsonContent);
  assert.equal(definition.function.name, 'roll_dice');
  assert.equal(definition.function.description, 'Roll dice.');
  assert.deepEqual(definition.function.parameters, { type: 'object', properties: { sides: { type: 'number' } } });
});

test('imports raw OpenAI tool definitions as skill drafts', () => {
  const parsed = parseSkillArchiveJson(JSON.stringify({
    type: 'function',
    function: {
      name: 'weather_lookup',
      description: 'Look up weather.',
      parameters: { type: 'object', properties: { city: { type: 'string' } } },
    },
  }));

  assert.equal(parsed.name, 'weather_lookup');
  assert.equal(parsed.executionJson, null);
  assert.equal(parsed.origin, 'imported');
});

test('rejects JSON without skill data', () => {
  assert.throws(() => parseSkillArchiveJson('{invalid'), /不是合法的 JSON 文件/);
  assert.throws(() => parseSkillArchiveJson('{"foo":"bar"}'), /未找到技能数据/);
});
