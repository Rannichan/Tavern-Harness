import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  canApproveNonInteractive,
  formatInspection,
  highRiskCapabilities,
  parseSkillCliArgs,
} from '../bin/skill-cli.mjs';

const root = new URL('..', import.meta.url).pathname;
const dataDir = mkdtempSync(join(tmpdir(), 'tavern-harness-cli-'));
after(() => rmSync(dataDir, { recursive: true, force: true }));

test('routes only explicit skill subcommands and preserves normal startup arguments', () => {
  assert.equal(parseSkillCliArgs([]), null);
  assert.equal(parseSkillCliArgs(['--no-open']), null);
  assert.deepEqual(parseSkillCliArgs(['skill', 'inspect', 'owner/repo', '--json']), {
    command: 'inspect', value: 'owner/repo', yes: false, json: true,
  });
  assert.deepEqual(parseSkillCliArgs(['skill', 'add', 'owner/repo', '--yes']), {
    command: 'add', value: 'owner/repo', yes: true, json: false,
  });
  assert.throws(() => parseSkillCliArgs(['skill', 'add', 'owner/repo', 'extra']));
  assert.throws(() => parseSkillCliArgs(['skill', 'add', 'owner/repo', '--force']));
  assert.throws(() => parseSkillCliArgs(['skill', 'remove', 'name', '--yes']));
});

test('non-interactive approval cannot bypass high-risk capabilities', () => {
  const safe = { permissions: ['workspace.read'] };
  const risky = { permissions: ['workspace.read', 'workspace.write', 'shell.execute'] };
  assert.equal(canApproveNonInteractive(safe), true);
  assert.equal(canApproveNonInteractive(risky), false);
  assert.deepEqual(highRiskCapabilities(risky.permissions), ['workspace.write', 'shell.execute']);
});

test('inspection output includes permissions and integrity details', () => {
  const output = formatInspection({
    qualifiedName: 'github.com/owner/repo/example',
    metadata: { version: '1.0.0' },
    sourceUri: 'https://github.com/owner/repo',
    sourceRevision: 'main',
    integrityHash: 'sha256-test',
    permissions: ['workspace.read'],
    files: [{ path: 'SKILL.md' }],
    totalSize: 123,
    warnings: [],
  });
  assert.match(output, /Permissions: workspace\.read/);
  assert.match(output, /Hash: sha256-test/);
  assert.match(output, /Revision: main/);
});

test('CLI list reads the shared registry without starting Vite', () => {
  const result = spawnSync(process.execPath, ['bin/cli.js', 'skill', 'list', '--json'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, TAVERN_HARNESS_DATA_DIR: dataDir },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), []);
  assert.doesNotMatch(result.stdout, /Local:/);
});
