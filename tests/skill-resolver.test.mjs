import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { inspectSkillPackage } from '../server/skills/validator.mjs';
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
  missingRuntimeCapabilities,
  resolveInstalledSkill,
  skillToolCallableName,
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

test('discovers only automatically discoverable Skills and excludes loaded names', () => {
  const loaded = new Set(['local/already-loaded']);
  const result = discoverableSkills([
    skill('auto'),
    skill('manual', { activationMode: 'manual' }),
    skill('unavailable', { enabled: false }),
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

test('explicit Skill references resolve manual Skills by unique short name', () => {
  const manual = skill('character-card-author', { activationMode: 'manual' });
  assert.equal(resolveInstalledSkill([manual], 'character-card-author'), manual);
  assert.equal(resolveInstalledSkill([manual], '/character-card-author'), manual);
  assert.equal(resolveInstalledSkill([manual], 'local/character-card-author'), manual);
  assert.equal(resolveInstalledSkill([
    manual,
    skill('character-card-author', { id: 2, qualifiedName: 'github.com/owner/repo/character-card-author' }),
  ], 'character-card-author'), null);
  assert.equal(resolveInstalledSkill([skill('disabled', { activationMode: 'disabled' })], 'disabled'), null);
});

test('manual Skills can be explicitly loaded and repeat loading is prevented', () => {
  const state = createSkillTaskState();
  const record = skill('translator', { activationMode: 'manual' });
  const first = loadSkillIntoTask(state, record, '# Workflow\nTranslate the file.', true);
  assert.equal(first.ok, true);
  assert.match(first.output, /<skill_context name="local\/translator"/);
  assert.match(first.output, /mounted read-only at \$SKILLS_DIR\/translator\//);
  assert.match(first.output, /Translate the file/);
  const second = loadSkillIntoTask(state, record, '# Workflow');
  assert.equal(second.ok, false);
  assert.match(second.output, /already loaded/);
});

test('loaded Skill context reports a failed workspace mount accurately', () => {
  const result = loadSkillIntoTask(createSkillTaskState(), skill('unmounted'), '# Workflow');
  assert.equal(result.ok, true);
  assert.match(result.output, /could not be mounted/);
  assert.doesNotMatch(result.output, /mounted read-only/);
});

test('namespaces contributed tools and enforces runtime capabilities', () => {
  const first = skillToolCallableName('local/alpha', 'summarize');
  const second = skillToolCallableName('local/beta', 'summarize');
  assert.notEqual(first, second);
  assert.match(first, /^skill_local_alpha_summarize$/);
  assert.deepEqual(missingRuntimeCapabilities({ type: 'http_get', url: 'https://example.com' }, new Set()), ['network.public']);
  assert.deepEqual(missingRuntimeCapabilities({ type: 'shell', script: 'echo ok' }, new Set(['shell.execute'])), []);
});

test('server inspection accepts standard SKILL.md metadata without a version', () => {
  const markdown = `---\nname: runtime-test\ndescription: Runtime test\n---\n\n# Workflow\nUse the tool.\n`;
  const inspection = inspectSkillPackage([{ path: 'SKILL.md', content: markdown }]);
  assert.equal(inspection.metadata.version, '0.0.0');
});

test('server inspection validates and namespaces contributed tool definitions', () => {
  const markdown = `---\nname: runtime-test\nversion: 1.0.0\ndescription: Runtime test\npermissions:\n  - network.public\n---\n\n# Workflow\nUse the tool.\n`;
  const manifest = JSON.stringify({ schemaVersion: 1, entry: 'SKILL.md', contributes: { tools: ['tools/definitions.json'] } });
  const definitions = JSON.stringify({ tools: [{
    type: 'function',
    function: { name: 'fetch-page', description: 'Fetch a page', parameters: { type: 'object', properties: {} } },
    execution: { type: 'http_get', url: 'https://example.com' },
  }] });
  const inspection = inspectSkillPackage([
    { path: 'SKILL.md', content: markdown },
    { path: 'manifest.json', content: manifest },
    { path: 'tools/definitions.json', content: definitions },
  ]);
  assert.equal(inspection.contributedToolDefinitions[0].toolName, 'skill_local_runtime-test_fetch-page');
  assert.equal(JSON.parse(inspection.contributedToolDefinitions[0].executionJson).type, 'http_get');
});

test('server inspection rejects instructions beyond the runtime limit', () => {
  const markdown = `---\nname: oversized\nversion: 1.0.0\ndescription: Oversized\n---\n\n${'x'.repeat(40_001)}`;
  assert.throws(() => inspectSkillPackage([{ path: 'SKILL.md', content: markdown }]), (error) => error?.code === 'SKILL_INSTRUCTIONS_TOO_LARGE');
});

test('server inspection reports instruction size and estimated tokens', () => {
  const instructions = 'x'.repeat(3_800);
  const markdown = `---\nname: measured\nversion: 1.0.0\ndescription: Measured\n---\n\n${instructions}`;
  const inspection = inspectSkillPackage([{ path: 'SKILL.md', content: markdown }]);
  assert.equal(inspection.instructionChars, 3_800);
  assert.equal(inspection.estimatedTokens, 1_000);
});

test('load_skill enforces per-Skill and per-task loading limits', () => {
  const oversized = loadSkillIntoTask(createSkillTaskState(), skill('large'), 'x'.repeat(40_001));
  assert.equal(oversized.ok, false);
  assert.match(oversized.output, /40000-character/);

  const state = createSkillTaskState();
  for (const name of ['one', 'two', 'three']) assert.equal(loadSkillIntoTask(state, skill(name), 'ok').ok, true);
  const fourth = loadSkillIntoTask(state, skill('four'), 'ok');
  assert.equal(fourth.ok, false);
  assert.match(fourth.output, /at most 3 Skills/);
});
