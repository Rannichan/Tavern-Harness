import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const { availableSkillShortcuts, isBareSkillShortcut, parseMagicCommand, suggestMagicCommands } = await vite.ssrLoadModule('/src/core/turnLoop.ts');
const { highlightSkillReferences, renderMarkdown } = await vite.ssrLoadModule('/src/core/markdown.ts');
const { executeToolCall } = await vite.ssrLoadModule('/src/core/tools/toolExecutor.ts');

const context = (overrides = {}) => ({
  sessionId: 1,
  npcId: 1,
  requestConfirmation: async () => false,
  ...overrides,
});

test('install_skill routes one GitHub source and optional skill through the host callback', async () => {
  let received = null;
  const result = await executeToolCall('install_skill', JSON.stringify({ source: 'owner/repo', skill: 'demo-skill' }), context({
    installSkill: async (source, skill) => { received = { source, skill }; return 'INSTALLED'; },
  }));
  assert.equal(result, 'INSTALLED');
  assert.deepEqual(received, { source: 'owner/repo', skill: 'demo-skill' });
  assert.match(await executeToolCall('install_skill', JSON.stringify({ source: 'owner/repo', force: true }), context()), /only source/);
  assert.match(await executeToolCall('install_skill', JSON.stringify({ source: 'owner/repo', global: true }), context()), /only source/);
  assert.match(await executeToolCall('install_skill', JSON.stringify({ source: 'owner/repo --force' }), context()), /whitespace/);
  assert.match(await executeToolCall('install_skill', JSON.stringify({ source: '-x/repo' }), context()), /must not contain options/);
  assert.match(await executeToolCall('install_skill', JSON.stringify({ source: 'owner/repo', skill: 1 }), context()), /non-empty/);
  assert.match(await executeToolCall('install_skill', JSON.stringify({ source: 'owner/repo' }), context()), /unavailable/);
});

test('uninstall_skill routes one Skill name through the host callback', async () => {
  let received = null;
  const result = await executeToolCall('uninstall_skill', JSON.stringify({ name: 'demo-skill' }), context({
    uninstallSkill: async (name) => { received = name; return 'UNINSTALLED'; },
  }));
  assert.equal(result, 'UNINSTALLED');
  assert.equal(received, 'demo-skill');
  assert.match(await executeToolCall('uninstall_skill', JSON.stringify({ name: 'demo-skill', force: true }), context()), /only name/);
  assert.match(await executeToolCall('uninstall_skill', JSON.stringify({ name: '   ' }), context()), /requires a Skill name/);
  assert.match(await executeToolCall('uninstall_skill', JSON.stringify({ name: 'demo skill' }), context()), /whitespace/);
  assert.match(await executeToolCall('uninstall_skill', JSON.stringify({ name: '-x' }), context()), /must not contain options/);
  assert.match(await executeToolCall('uninstall_skill', JSON.stringify({ name: 'demo-skill' }), context()), /unavailable/);
});

test('Skill shortcuts are Tavern Keeper-only, autocomplete, and preserve qualified names', () => {
  const record = (name, qualifiedName = `local/${name}`, overrides = {}) => ({
    name, qualifiedName, description: `Use ${name}`, enabled: true, activationMode: 'manual', unavailableReason: null, ...overrides,
  });
  const shortcuts = availableSkillShortcuts([
    record('translator'),
    record('reviewer', 'agents/user/reviewer'),
    record('new'),
    record('duplicate', 'local/duplicate'),
    record('duplicate', 'agents/user/duplicate'),
    record('broken', 'local/broken', { unavailableReason: 'missing runtime' }),
  ]);
  assert.deepEqual(shortcuts.map((shortcut) => shortcut.command), [
    '/agents/user/duplicate',
    '/local/duplicate',
    '/local/new',
    '/reviewer',
    '/translator',
  ]);
  assert.equal(parseMagicCommand('/translator', false, 'NPC', true, []), null);
  assert.equal(parseMagicCommand('/translator', false, 'NPC', true, shortcuts), null);
  assert.equal(isBareSkillShortcut('  /TRANSLATOR  ', shortcuts), true);
  assert.equal(isBareSkillShortcut('/new', shortcuts), false);
  assert.equal(parseMagicCommand('/translator Translate this card', false, 'NPC', true, shortcuts), null);
  assert.equal(parseMagicCommand('/local/new\nReview this card', false, 'NPC', true, shortcuts), null);
  assert.deepEqual(parseMagicCommand('/new', false, 'NPC', true, shortcuts), { text: '/new' });
  assert.equal(parseMagicCommand('/skill use local/translator', false, 'NPC', true, shortcuts), null);
  assert.deepEqual(suggestMagicCommands('/tra', 'NPC', true, shortcuts), [{ text: '/translator', description: 'Use translator' }]);
  assert.ok(suggestMagicCommands('/', 'NPC', true, shortcuts).some((command) => command.text === '/translator'));
});

test('installed Skill references are highlighted inside message prose', () => {
  const html = renderMarkdown('/character-card-author 看下这个skill，有没有内置的代码脚本');
  const highlighted = highlightSkillReferences(html, ['/character-card-author']);
  assert.match(highlighted, /<span class="skill-reference"[^>]*>\/character-card-author<\/span>/);
  assert.equal(highlightSkillReferences('<code>/character-card-author</code>', ['/character-card-author']), '<code>/character-card-author</code>');
  assert.doesNotMatch(highlightSkillReferences('<p>/character-card-authoring</p>', ['/character-card-author']), /skill-reference/);
});
