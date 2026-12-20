import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  buildSkillCliRequest,
  buildSkillRemoveCliRequest,
  installSkillWithCli,
  normalizeSkillCliName,
  normalizeSkillCliSource,
  removeSkillWithCli,
} from '../server/skills/cliInstaller.mjs';

const projectDir = mkdtempSync(join(tmpdir(), 'tavern-remove-project-'));
const homeDir = mkdtempSync(join(tmpdir(), 'tavern-remove-home-'));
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

test('builds the standard npx skills add request with fixed global scope and universal target', () => {
  const request = buildSkillCliRequest({ source: ' owner/repo ', skill: 'demo-skill' });
  assert.equal(request.source, 'owner/repo');
  assert.equal(request.skill, 'demo-skill');
  assert.equal(request.command, 'npx skills add owner/repo --skill demo-skill -g --agent universal -y');
  assert.deepEqual(request.args, [
    '--yes', 'skills', 'add', 'owner/repo',
    '--skill', 'demo-skill',
    '-g',
    '--agent', 'universal', '-y', '--json',
  ]);
  assert.equal(buildSkillCliRequest({ source: 'owner/repo@demo-skill' }).source, 'owner/repo@demo-skill');
  assert.equal(
    buildSkillCliRequest({ source: 'https://github.com/owner/repo/tree/main/skills/demo' }).source,
    'https://github.com/owner/repo/tree/main/skills/demo',
  );
  assert.equal(buildSkillCliRequest({ source: 'owner/repo', global: false }).command, 'npx skills add owner/repo -g --agent universal -y');
});

test('rejects non-GitHub sources, options, paths, and unsafe tokens', () => {
  const invalidSources = [
    '',
    '   ',
    '/tmp/local-skill',
    './local-skill',
    '../local-skill',
    'file:///tmp/local-skill',
    'https://gitlab.com/owner/repo',
    'https://token@github.com/owner/repo',
    'https://github.com/owner/repo?ref=main',
    'https://github.com/owner/repo#fragment',
    'https://github.com/owner/repo/blob/main/SKILL.md',
    'owner/repo --force',
    '-x/owner/repo',
    'owner/repo;rm',
    'owner/repo/../escape',
    'owner/repo@../escape',
    'owner/',
    'owner/repo\nnext',
  ];
  for (const source of invalidSources) {
    assert.throws(() => normalizeSkillCliSource(source), (error) => error?.code === 'INVALID_SKILL_SOURCE', source);
  }
  for (const skill of ['*', 'demo/name', '--all', 'UPPER', 'demo skill', '-demo', '   ']) {
    assert.throws(() => normalizeSkillCliName(skill), (error) => error?.code === 'INVALID_SKILL_NAME', skill);
  }
  assert.equal(normalizeSkillCliName(undefined), null);
  assert.equal(normalizeSkillCliName('demo-skill'), 'demo-skill');
});

test('installSkillWithCli parses installed entries and failures from JSON output', async () => {
  const calls = [];
  const result = await installSkillWithCli({ source: 'owner/repo', skill: 'demo-skill' }, {
    cwd: '/tmp/project',
    run: async (args, options) => {
      calls.push({ args, options });
      return {
        exitCode: 0,
        stdout: JSON.stringify([{ name: 'demo-skill', status: 'installed' }]),
        stderr: '',
      };
    },
  });
  assert.equal(result.command, 'npx skills add owner/repo --skill demo-skill -g --agent universal -y');
  assert.deepEqual(result.installed, ['demo-skill']);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, [
    '--yes', 'skills', 'add', 'owner/repo',
    '--skill', 'demo-skill',
    '-g',
    '--agent', 'universal', '-y', '--json',
  ]);
  assert.equal(calls[0].options.cwd, '/tmp/project');

  await assert.rejects(
    () => installSkillWithCli({ source: 'owner/repo' }, {
      run: async () => ({
        exitCode: 1,
        stdout: JSON.stringify([{ name: 'bad-skill', status: 'failed', error: 'security audit blocked' }]),
        stderr: '',
      }),
    }),
    (error) => error?.code === 'SKILL_CLI_INSTALL_FAILED' && /security audit blocked/.test(error.message),
  );

  await assert.rejects(
    () => installSkillWithCli({ source: 'owner/repo' }, {
      run: async () => ({ exitCode: 1, stdout: '', stderr: 'network unavailable' }),
    }),
    (error) => error?.code === 'SKILL_CLI_INSTALL_FAILED' && /network unavailable/.test(error.message),
  );

  await assert.rejects(
    () => installSkillWithCli({ source: 'owner/repo' }, {
      run: async () => ({ exitCode: 0, stdout: '[]', stderr: '' }),
    }),
    (error) => error?.code === 'SKILL_CLI_INSTALL_FAILED',
  );

  await assert.rejects(
    () => installSkillWithCli({ source: 'owner/repo' }, {
      cwd: '/tmp/project',
      run: async () => ({
        exitCode: 0,
        stdout: JSON.stringify([{ name: 'demo-skill', status: 'installed', path: '/tmp/other/.claude/skills/demo-skill' }]),
        stderr: '',
      }),
    }),
    (error) => error?.code === 'SKILL_CLI_WRONG_DIRECTORY' && /standard Skill directories/.test(error.message),
  );
});

test('installSkillWithCli ignores non-JSON noise before the JSON result', async () => {
  const result = await installSkillWithCli({ source: 'owner/repo' }, {
    run: async () => ({
      exitCode: 0,
      stdout: 'npm notice\n[{"name":"demo-skill","status":"installed"}]\n',
      stderr: '',
    }),
  });
  assert.deepEqual(result.installed, ['demo-skill']);
});

test('builds the standard npx skills remove request for each standard scope', () => {
  const user = buildSkillRemoveCliRequest({ installPath: 'agents-user.palmifer' });
  assert.equal(user.command, 'npx skills remove palmifer -g --agent universal -y');
  assert.deepEqual(user.args, ['--yes', 'skills', 'remove', 'palmifer', '-g', '--agent', 'universal', '-y']);
  const project = buildSkillRemoveCliRequest({ installPath: 'agents-project.palmifer' });
  assert.equal(project.command, 'npx skills remove palmifer --agent universal -y');
  assert.deepEqual(project.args, ['--yes', 'skills', 'remove', 'palmifer', '--agent', 'universal', '-y']);
  for (const installPath of ['', '../escape', 'local.skill', 'agents-user.', 'agents-universal.palmifer', undefined]) {
    assert.throws(
      () => buildSkillRemoveCliRequest({ installPath }),
      (error) => error?.code === 'INVALID_SKILL_INSTALL_PATH',
      String(installPath),
    );
  }
});

test('removeSkillWithCli runs the CLI for user and project Skills and reports failures', async () => {
  const calls = [];
  const result = await removeSkillWithCli({ installPath: 'agents-user.palmifer' }, {
    cwd: '/tmp/project',
    run: async (args, options) => {
      calls.push({ args, options });
      return { exitCode: 0, stdout: 'Done!', stderr: '' };
    },
  });
  assert.equal(result.command, 'npx skills remove palmifer -g --agent universal -y');
  assert.deepEqual(result.removed, ['palmifer']);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['--yes', 'skills', 'remove', 'palmifer', '-g', '--agent', 'universal', '-y']);
  assert.equal(calls[0].options.cwd, '/tmp/project');

  await assert.rejects(
    () => removeSkillWithCli({ installPath: 'agents-user.palmifer' }, {
      run: async () => ({ exitCode: 1, stdout: '', stderr: 'remove failed' }),
    }),
    (error) => error?.code === 'SKILL_CLI_REMOVE_FAILED' && /remove failed/.test(error.message),
  );

  const lingering = join(homeDir, '.agents', 'skills', 'lingering');
  mkdirSync(lingering, { recursive: true });
  writeFileSync(join(lingering, 'SKILL.md'), '---\nname: lingering\ndescription: Linger\n---\n\nBody.\n');
  await assert.rejects(
    () => removeSkillWithCli({ installPath: 'agents-user.lingering' }, {
      run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    }),
    (error) => error?.code === 'SKILL_CLI_REMOVE_FAILED' && /did not remove/.test(error.message),
  );
  rmSync(lingering, { recursive: true, force: true });
});
