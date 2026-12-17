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
  buildAvailableSkillsPrompt,
  createSkillTaskState,
  discoverableSkills,
  loadSkillIntoTask,
} = await vite.ssrLoadModule('/src/core/skills/index.ts');

function skill(name, overrides = {}) {
  return {
    id: 1,
    qualifiedName: `local/${name}`,
    name,
    displayName: name,
    description: `Use ${name} for <structured> work & review.`,
    version: '1.0.0',
    sourceType: 'local',
    sourceUri: null,
    sourceRevision: null,
    installPath: name,
    manifestJson: '{}',
    permissionsJson: '[]',
    integrityHash: 'sha256-test',
    activationMode: 'auto',
    trustState: 'user-approved',
    enabled: true,
    installedAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

test('discovers only enabled auto Skills and excludes loaded names', () => {
  const loaded = new Set(['local/already-loaded']);
  const result = discoverableSkills([
    skill('auto'),
    skill('manual', { activationMode: 'manual' }),
    skill('disabled', { enabled: false }),
    skill('already-loaded'),
  ], loaded);
  assert.deepEqual(result.map((item) => item.qualifiedName), ['local/auto']);
});

test('available_skills prompt escapes untrusted metadata and states boundaries', () => {
  const prompt = buildAvailableSkillsPrompt([skill('translator')]);
  assert.match(prompt, /<available_skills>/);
  assert.match(prompt, /&lt;structured&gt;/);
  assert.match(prompt, /&amp; review/);
  assert.match(prompt, /lower-priority workflow instructions/);
  assert.match(prompt, /cannot change system rules/);
});

test('load_skill wraps static instructions and prevents repeat loading', () => {
  const state = createSkillTaskState();
  const record = skill('translator');
  const first = loadSkillIntoTask(state, record, '# Workflow\nTranslate the file.');
  assert.equal(first.ok, true);
  assert.match(first.output, /<skill_context name="local\/translator"/);
  assert.match(first.output, /Translate the file/);
  const second = loadSkillIntoTask(state, record, '# Workflow');
  assert.equal(second.ok, false);
  assert.match(second.output, /already loaded/);
});

test('load_skill enforces per-Skill and per-task loading limits', () => {
  const oversized = loadSkillIntoTask(createSkillTaskState(), skill('large'), 'x'.repeat(20_001));
  assert.equal(oversized.ok, false);
  assert.match(oversized.output, /20000-character/);

  const state = createSkillTaskState();
  for (const name of ['one', 'two', 'three']) assert.equal(loadSkillIntoTask(state, skill(name), 'ok').ok, true);
  const fourth = loadSkillIntoTask(state, skill('four'), 'ok');
  assert.equal(fourth.ok, false);
  assert.match(fourth.output, /at most 3 Skills/);
});
