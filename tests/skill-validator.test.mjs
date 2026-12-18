import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const { inspectSkillMarkdown, inspectSkillPackage, SkillValidationError } = await vite.ssrLoadModule('/src/core/skills/index.ts');

const validSkill = `---
name: character-card-translator
version: 1.0.0
description: 翻译角色卡并保持 JSON 字段与结构
license: MIT
compatibility: "tavern-harness >=1.1"
activation:
  mode: auto
permissions:
  - workspace.read
  - workspace.write
requires:
  tools:
    - file_read
    - file_write
---

# Character Card Translator

保持字段名称和 JSON 结构。
`;

test('parses the documented SKILL.md contract', () => {
  const inspection = inspectSkillMarkdown(validSkill);
  assert.equal(inspection.qualifiedName, 'local/character-card-translator');
  assert.equal(inspection.metadata.activation.mode, 'auto');
  assert.deepEqual(inspection.permissions, ['workspace.read', 'workspace.write']);
  assert.deepEqual(inspection.requiredTools, ['file_read', 'file_write']);
  assert.match(inspection.instructions, /保持字段名称/);
  assert.match(inspection.integrityHash, /^fnv128-/);
});

test('uses stable validation error codes for required metadata', () => {
  for (const [field, code] of [['name', 'MISSING_NAME'], ['description', 'MISSING_DESCRIPTION']]) {
    const markdown = validSkill.replace(new RegExp(`^${field}:.*\\n`, 'm'), '');
    assert.throws(() => inspectSkillMarkdown(markdown), (error) => error instanceof SkillValidationError && error.code === code);
  }
});

test('accepts standard SKILL.md metadata without a version', () => {
  const inspection = inspectSkillMarkdown(validSkill.replace(/^version:.*\n/m, ''));
  assert.equal(inspection.metadata.version, '0.0.0');
});

test('rejects unknown schema versions and capabilities', () => {
  assert.throws(() => inspectSkillPackage([
    { path: 'SKILL.md', size: validSkill.length, content: validSkill },
    { path: 'manifest.json', size: 38, content: '{"schemaVersion":2,"entry":"SKILL.md"}' },
  ]), (error) => error.code === 'UNSUPPORTED_SCHEMA_VERSION');
  assert.throws(() => inspectSkillMarkdown(validSkill.replace('workspace.write', 'network.private')), (error) => error.code === 'UNKNOWN_CAPABILITY');
});

test('rejects traversal, absolute paths, symlinks, duplicate entries and limits', () => {
  const malicious = [
    [{ path: '../escape', size: 1, content: 'x' }],
    [{ path: '/absolute', size: 1, content: 'x' }],
    [{ path: 'link', size: 0, kind: 'symlink' }],
  ];
  for (const files of malicious) assert.throws(() => inspectSkillPackage(files), SkillValidationError);

  assert.throws(() => inspectSkillPackage([
    { path: 'SKILL.md', size: validSkill.length, content: validSkill },
    { path: './SKILL.md', size: validSkill.length, content: validSkill },
  ]), (error) => error.code === 'DUPLICATE_ENTRY');
  assert.throws(() => inspectSkillPackage([{ path: 'SKILL.md', size: validSkill.length, content: validSkill }], {
    limits: { maxSkillMarkdownBytes: 10 },
  }), (error) => error.code === 'SKILL_MARKDOWN_TOO_LARGE');
});

test('reports scripts and contributed tools without executing them', () => {
  const manifest = JSON.stringify({ schemaVersion: 1, entry: 'SKILL.md', contributes: { tools: ['tools/definitions.json'] } });
  const inspection = inspectSkillPackage([
    { path: 'SKILL.md', size: validSkill.length, content: validSkill },
    { path: 'manifest.json', size: manifest.length, content: manifest },
    { path: 'tools/definitions.json', size: 2, content: '{}' },
    { path: 'scripts/setup.js', size: 4, content: 'noop' },
  ]);
  assert.deepEqual(inspection.contributedTools, ['tools/definitions.json']);
  assert.equal(inspection.warnings.length, 2);
});
