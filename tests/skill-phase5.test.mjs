import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { normalizeGitHubSkillSource, fetchGitHubSkillMarkdown } from '../server/skills/source.mjs';
import { inspectSkillUpdate } from '../server/skills/installer.mjs';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const { availableSkillShortcuts, parseMagicCommand, suggestMagicCommands } = await vite.ssrLoadModule('/src/core/turnLoop.ts');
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

test('pins GitHub Skill content to a commit SHA', async () => {
  const originalFetch = globalThis.fetch;
  const sha = 'a'.repeat(40);
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    if (String(url).includes('/repos/owner/repo/commits/main')) return new Response(JSON.stringify({ sha }), { status: 200 });
    if (String(url).includes('raw.githubusercontent.com')) return new Response('---\nname: pinned\nversion: 1.0.0\ndescription: Pinned\n---\n\nPinned.', { status: 200 });
    throw new Error(`Unexpected URL: ${url}`);
  };
  try {
    const fetched = await fetchGitHubSkillMarkdown('https://github.com/owner/repo/tree/main');
    assert.equal(fetched.sourceRevision, sha);
    assert.ok(urls.some((url) => url.includes(`/${sha}/SKILL.md`)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('update inspection reports content and permission changes without applying them', async () => {
  const originalFetch = globalThis.fetch;
  const sha = 'b'.repeat(40);
  globalThis.fetch = async (url) => {
    if (/api\.github\.com\/repos\/owner\/repo$/.test(String(url))) return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 });
    if (String(url).includes('/commits/main')) return new Response(JSON.stringify({ sha }), { status: 200 });
    if (String(url).includes('raw.githubusercontent.com')) return new Response('---\nname: updater\nversion: 2.0.0\ndescription: Updated\npermissions:\n  - workspace.read\n  - workspace.write\n---\n\nUpdated.', { status: 200 });
    throw new Error(`Unexpected URL: ${url}`);
  };
  try {
    const update = await inspectSkillUpdate({
      qualifiedName: 'github.com/owner/repo/updater', name: 'updater', version: '1.0.0', sourceType: 'git',
      sourceUri: 'https://github.com/owner/repo', sourceRevision: 'old', permissionsJson: '["workspace.read"]', integrityHash: 'old-hash',
    });
    assert.equal(update.updateAvailable, true);
    assert.deepEqual(update.permissionDiff, { added: ['workspace.write'], removed: [] });
    assert.equal(update.previousVersion, '1.0.0');
    assert.equal(update.sourceRevision, sha);
  } finally {
    globalThis.fetch = originalFetch;
  }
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

test('Skill shortcuts are Tavern Keeper-only, autocomplete, and preserve qualified names', () => {
  const record = (name, qualifiedName = `local/${name}`, overrides = {}) => ({
    name, qualifiedName, description: `Use ${name}`, enabled: true, activationMode: 'manual', unavailableReason: null, ...overrides,
  });
  const shortcuts = availableSkillShortcuts([
    record('translator'),
    record('reviewer', 'github.com/owner/repo/reviewer'),
    record('new'),
    record('duplicate', 'local/duplicate'),
    record('duplicate', 'github.com/owner/repo/duplicate'),
    record('broken', 'local/broken', { unavailableReason: 'missing runtime' }),
  ]);
  assert.deepEqual(shortcuts.map((shortcut) => shortcut.command), [
    '/github.com/owner/repo/duplicate',
    '/local/duplicate',
    '/local/new',
    '/reviewer',
    '/translator',
  ]);
  assert.equal(parseMagicCommand('/translator', false, 'NPC', true, []), null);
  assert.deepEqual(parseMagicCommand('/translator', false, 'NPC', true, shortcuts), {
    text: '/skill', name: 'local/translator',
  });
  assert.deepEqual(parseMagicCommand('/local/new', false, 'NPC', true, shortcuts), {
    text: '/skill', name: 'local/new',
  });
  assert.equal(parseMagicCommand('/skill use local/translator', false, 'NPC', true, shortcuts), null);
  assert.deepEqual(suggestMagicCommands('/tra', 'NPC', true, shortcuts), [{ text: '/translator', description: 'Use translator' }]);
  assert.ok(suggestMagicCommands('/', 'NPC', true, shortcuts).some((command) => command.text === '/translator'));
});
