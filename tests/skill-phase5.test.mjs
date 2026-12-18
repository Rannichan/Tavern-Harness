import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { normalizeGitHubSkillSource } from '../server/skills/source.mjs';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const { parseMagicCommand, suggestMagicCommands } = await vite.ssrLoadModule('/src/core/turnLoop.ts');
const { executeToolCall } = await vite.ssrLoadModule('/src/core/tools/toolExecutor.ts');

const context = (overrides = {}) => ({
  sessionId: 1,
  npcId: 1,
  requestConfirmation: async () => false,
  ...overrides,
});

test('normalizes only one public GitHub Skill source', () => {
  assert.equal(normalizeGitHubSkillSource('owner/repo/path').sourceUri, 'https://github.com/owner/repo/tree/HEAD/path');
  assert.equal(normalizeGitHubSkillSource('https://github.com/owner/repo/tree/main/path').subdirectory, 'path');
  for (const source of [
    'https://example.com/owner/repo',
    'https://token@github.com/owner/repo',
    'owner/repo --force',
    '-x/owner/repo',
    'owner/repo;rm',
  ]) assert.throws(() => normalizeGitHubSkillSource(source));
});

test('install_skill accepts exactly one source and remains host-routed', async () => {
  let received = '';
  const result = await executeToolCall('install_skill', JSON.stringify({ source: 'owner/repo' }), context({
    installSkill: async (source) => { received = source; return 'INSPECTED'; },
  }));
  assert.equal(result, 'INSPECTED');
  assert.equal(received, 'owner/repo');
  assert.match(await executeToolCall('install_skill', JSON.stringify({ source: 'owner/repo', force: true }), context()), /exactly one/);
  assert.match(await executeToolCall('install_skill', JSON.stringify({ source: ['owner/repo'] }), context()), /exactly one/);
  assert.match(await executeToolCall('install_skill', JSON.stringify({ source: 'owner/repo' }), context()), /unavailable/);
});

test('Skill slash commands are Tavern Keeper-only and preserve names', () => {
  assert.equal(parseMagicCommand('/skill list', false, 'NPC', true, false), null);
  assert.deepEqual(parseMagicCommand('/skill list', false, 'NPC', true, true), { text: '/skill list' });
  assert.deepEqual(parseMagicCommand('/skill use local/translator', false, 'NPC', true, true), {
    text: '/skill use', name: 'local/translator',
  });
  assert.equal(parseMagicCommand('/skill use local/translator extra', false, 'NPC', true, true), null);
  assert.ok(suggestMagicCommands('/skill', 'NPC', true, true).some((command) => command.text === '/skill use'));
  assert.equal(suggestMagicCommands('/skill', 'NPC', true, false).length, 0);
});
