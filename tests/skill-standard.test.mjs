import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  inspectStandardSkillDirectory,
  resolveStandardSkillDirectory,
  scanStandardSkills,
  standardSkillToken,
} from '../server/skills/standard.mjs';
import { inspectSkillSource } from '../server/skills/installer.mjs';

const projectDir = mkdtempSync(join(tmpdir(), 'tavern-standard-project-'));
const homeDir = mkdtempSync(join(tmpdir(), 'tavern-standard-home-'));
const previousEnv = {
  TAVERN_HARNESS_PROJECT_DIR: process.env.TAVERN_HARNESS_PROJECT_DIR,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
};
process.env.TAVERN_HARNESS_PROJECT_DIR = projectDir;
process.env.HOME = homeDir;
process.env.USERPROFILE = homeDir;

after(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(homeDir, { recursive: true, force: true });
});

test('local inspection only accepts Skill packages and markdown', async () => {
  const inspection = await inspectSkillSource({
    type: 'package',
    files: [{ path: 'SKILL.md', contentBase64: Buffer.from('---\nname: local-package\ndescription: Local package\n---\n\nBody.').toString('base64') }],
  });
  assert.equal(inspection.qualifiedName, 'local/local-package');
  await assert.rejects(() => inspectSkillSource({ type: 'github', source: 'owner/repo' }), (error) => error.code === 'INVALID_SOURCE');
});

test('discovers standard .agents/skills folders with scoped tokens', () => {
  const projectSkill = join(projectDir, '.agents', 'skills', 'project-skill');
  const userSkill = join(homeDir, '.agents', 'skills', 'user-skill');
  for (const [directory, name] of [[projectSkill, 'project-skill'], [userSkill, 'user-skill']]) {
    mkdirSync(join(directory, 'references'), { recursive: true });
    writeFileSync(join(directory, 'SKILL.md'), `---\nname: ${name}\nversion: 1.0.0\ndescription: ${name} description\n---\n\n# ${name}\n`);
    writeFileSync(join(directory, 'references', 'guide.md'), 'guide');
  }
  writeFileSync(join(userSkill, 'SKILL.md'), `---\nname: user-skill\ndescription: user-skill description\nmetadata:\n  version: "2.3.4"\n  author: upstream\n---\n\n# user-skill\n`);
  const skills = scanStandardSkills();
  assert.deepEqual(skills.map((skill) => skill.qualifiedName), [
    'agents/project/project-skill',
    'agents/user/user-skill',
  ]);
  const project = skills[0];
  assert.equal(project.token, standardSkillToken('project', 'project-skill'));
  assert.equal(project.integrityHash.startsWith('sha256-'), true);
  assert.equal(skills[1].metadata.version, '2.3.4');
  assert.equal(skills[1].metadata.author, 'upstream');
  assert.equal(resolveStandardSkillDirectory(project.token), realpathSync(projectSkill));
  assert.equal(resolveStandardSkillDirectory('agents-project.missing'), null);
  assert.equal(resolveStandardSkillDirectory('agents-project..'), null);
  assert.equal(resolveStandardSkillDirectory('agents-universal.palmifer'), null);
});

test('does not scan the config directory outside .agents/skills', () => {
  const configSkill = join(homeDir, '.config', 'agents', 'skills', 'config-skill');
  mkdirSync(configSkill, { recursive: true });
  writeFileSync(join(configSkill, 'SKILL.md'), '---\nname: config-skill\ndescription: Config\n---\n\n# config-skill\n');
  assert.equal(scanStandardSkills().some((skill) => skill.name === 'config-skill'), false);
  rmSync(configSkill, { recursive: true, force: true });
});

test('standard Skill inspection rejects directories without SKILL.md', () => {
  const directory = join(projectDir, '.agents', 'skills', 'broken');
  mkdirSync(join(directory, 'nested'), { recursive: true });
  writeFileSync(join(directory, 'nested', 'readme.md'), 'no entry');
  assert.throws(() => inspectStandardSkillDirectory('project', 'broken', directory), (error) => error.code === 'MISSING_ENTRY');
});

test('standard Skill inspection rejects symbolic links', () => {
  const directory = join(projectDir, '.agents', 'skills', 'linked');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'SKILL.md'), '---\nname: linked\ndescription: Linked\n---\n\n# Linked\n');
  writeFileSync(join(directory, 'target.txt'), 'target');
  symlinkSync('target.txt', join(directory, 'alias.txt'));
  assert.throws(
    () => inspectStandardSkillDirectory('project', 'linked', directory),
    (error) => error.code === 'SYMLINK_NOT_ALLOWED' && /alias\.txt/.test(error.message),
  );
});
