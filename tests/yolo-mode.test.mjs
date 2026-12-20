import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

// Exercise the real store, IndexedDB settings, turn loop and Shell approval path.
// Model and command-service responses are deterministic; no API key is needed.
globalThis.crypto ??= webcrypto;
globalThis.document = {
  documentElement: { dataset: {}, style: { setProperty() {} } },
  querySelector: () => null,
};
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
};
if (!globalThis.CustomEvent) {
  globalThis.CustomEvent = class extends Event {
    constructor(type, options) {
      super(type, options);
      this.detail = options?.detail;
    }
  };
}

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  configFile: false,
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true },
});
const originalFetch = globalThis.fetch;
let db;
let useStore;
let unsubscribe;
let modelSteps = [];
const confirmations = [];
const shellApprovals = [];
const shellExecutions = [];
const skillInstalls = [];
const skillRemovals = [];
const skillMounts = [];
const skillUnmounts = [];
let cliSkillInstalled = false;
const tickets = new Map();
let ticketSequence = 0;
let scenarios = 0;
const records = new Map();
const recordSequences = new Map();
let persistenceWriter = null;
let startupFailuresRemaining = 3;
let startupAttempts = 0;

function jsonResponse(body) {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}

function toolResponse(name, args) {
  return {
    tool_calls: [{ index: 0, id: `call-${++ticketSequence}`, type: 'function',
      function: { name, arguments: JSON.stringify(args) } }],
  };
}

async function finish(turn) {
  let timer;
  try {
    await Promise.race([turn, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Conversation did not finish')), 3000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitForConfirmation() {
  if (useStore.getState().pendingConfirmation) return useStore.getState().pendingConfirmation;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error('Expected a confirmation request'));
    }, 3000);
    const stop = useStore.subscribe((state) => {
      if (state.pendingConfirmation) {
        clearTimeout(timer);
        stop();
        resolve(state.pendingConfirmation);
      }
    });
  });
}

function startConversation(...steps) {
  assert.equal(useStore.getState().streaming.sessionId, null);
  confirmations.length = 0;
  modelSteps = steps;
  return useStore.getState().sendMessage('Test tool approval');
}

try {
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options?.body ?? '{}');
    if (String(url).startsWith('/api-v3/')) {
      const path = String(url).slice('/api-v3'.length).replace(/\/$/, '');
      const clientId = payload.clientId;
      if (path === '/lock/status') return jsonResponse({ ok: true, lock: { writable: persistenceWriter === clientId, held: persistenceWriter != null } });
      if (path === '/lock/acquire') {
        if (persistenceWriter && persistenceWriter !== clientId) return new Response(JSON.stringify({ ok: false, message: 'Another browser currently holds the write lock' }), { status: 423, headers: { 'Content-Type': 'application/json' } });
        persistenceWriter = clientId;
        return jsonResponse({ ok: true, lock: { writable: true, held: true } });
      }
      if (path === '/lock/takeover') {
        persistenceWriter = clientId;
        return jsonResponse({ ok: true, lock: { writable: true, held: true } });
      }
      if (path === '/startup/snapshot') {
        startupAttempts++;
        if (startupFailuresRemaining-- > 0) {
          return new Response(JSON.stringify({ ok: false, message: 'Persistence server not running' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (!persistenceWriter) persistenceWriter = clientId;
        const collections = { settings: [], providers: [], npcs: [], sessions: [], worldBooks: [], tools: [], achievementUnlocks: [] };
        for (const [recordKey, value] of records) {
          const separator = recordKey.indexOf(':');
          const name = recordKey.slice(0, separator);
          if (collections[name]) collections[name].push({ key: recordKey.slice(separator + 1), value });
        }
        return jsonResponse({ ok: true, lock: { writable: persistenceWriter === clientId, held: true }, collections });
      }
      if (path === '/skills/list') {
        return jsonResponse({
          ok: true,
          skills: cliSkillInstalled ? [{
            id: 1,
            qualifiedName: 'agents/user/demo-skill',
            name: 'demo-skill',
            displayName: 'demo-skill',
            description: 'Demo skill',
            version: '0.0.0',
            sourceType: 'standard',
            installPath: 'agents-user.demo-skill',
            activationMode: 'manual',
            trustState: 'user-approved',
            unavailableReason: null,
            enabled: true,
          }] : [],
        });
      }
      if (path === '/skills/install-cli') {
        skillInstalls.push(payload);
        cliSkillInstalled = true;
        return jsonResponse({
          ok: true,
          command: `npx skills add ${payload.source}${payload.skill ? ` --skill ${payload.skill}` : ''} -g --agent universal -y`,
          installed: ['demo-skill'],
        });
      }
      if (path === '/skills/remove') {
        skillRemovals.push(payload);
        cliSkillInstalled = false;
        return jsonResponse({ ok: true });
      }
      const collection = payload.collection;
      const key = (value) => `${collection}:${String(value)}`;
      if (path === '/records/list') return jsonResponse({ ok: true, records: [...records.entries()]
        .filter(([recordKey]) => recordKey.startsWith(`${collection}:`))
        .map(([recordKey, value]) => ({ key: recordKey.slice(collection.length + 1), value })) });
      if (path === '/records/list-by-field') return jsonResponse({ ok: true, records: [...records.entries()]
        .filter(([recordKey]) => recordKey.startsWith(`${collection}:`))
        .map(([recordKey, value]) => ({ key: recordKey.slice(collection.length + 1), value }))
        .filter(({ value }) => value?.[payload.field] === payload.value) });
      if (path === '/records/get') return jsonResponse({ ok: true, record: records.has(key(payload.key)) ? { key: payload.key, value: records.get(key(payload.key)) } : null });
      if (persistenceWriter !== clientId) return new Response(JSON.stringify({ ok: false, message: 'Write lock required' }), { status: 423, headers: { 'Content-Type': 'application/json' } });
      if (path === '/records/allocate-id') {
        const id = (recordSequences.get(collection) ?? 1);
        recordSequences.set(collection, id + 1);
        return jsonResponse({ ok: true, id });
      }
      if (path === '/records/put') {
        records.set(key(payload.key), payload.value);
        return jsonResponse({ ok: true });
      }
      if (path === '/records/delete') {
        records.delete(key(payload.key));
        return jsonResponse({ ok: true });
      }
      if (path === '/records/clear') {
        for (const recordKey of [...records.keys()]) if (recordKey.startsWith(`${collection}:`)) records.delete(recordKey);
        return jsonResponse({ ok: true });
      }
      throw new Error(`Unexpected persistence request: ${path}`);
    }
    if (String(url).includes('/chat/completions')) {
      let delta = modelSteps.shift() ?? { content: 'Done.' };
      if (typeof delta === 'function') delta = await delta();
      return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    if (url === '/api-v2/session_create') return jsonResponse({ ok: true });
    if (url === '/api-v2/skill_mount') {
      skillMounts.push(payload);
      return jsonResponse({ ok: true, path: `skills/${payload.installPath}` });
    }
    if (url === '/api-v2/skill_unmount') {
      skillUnmounts.push(payload);
      return jsonResponse({ ok: true });
    }
    if (url === '/api-v2/skill_unmount_all') {
      skillUnmounts.push(payload);
      return jsonResponse({ ok: true, removed: 1 });
    }
    if (url === '/api-v2/exec') {
      if (payload.script === 'echo 1') return jsonResponse({ ok: true, output: '1' });
      if (payload.confirmationRequestId) {
        const ticket = tickets.get(payload.confirmationRequestId);
        assert.ok(ticket?.approved, 'Shell execution must use an approved ticket');
        assert.equal(payload.script, ticket.script);
        assert.equal(payload.session, ticket.session);
        tickets.delete(payload.confirmationRequestId);
        shellExecutions.push(payload);
        return jsonResponse({ ok: true, output: 'v22.0.0' });
      }
      const confirmationRequestId = `ticket-${++ticketSequence}`;
      tickets.set(confirmationRequestId, { ...payload, approved: false });
      return jsonResponse({ needConfirm: true, confirmationRequestId });
    }
    if (url === '/api-v2/approve') {
      const ticket = tickets.get(payload.confirmationRequestId);
      assert.ok(ticket, 'Approval must refer to an existing Shell request');
      ticket.approved = true;
      shellApprovals.push(payload.confirmationRequestId);
      return jsonResponse({ ok: true });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  ({ db } = await vite.ssrLoadModule('/src/db/database.ts'));
  const { initDatabase } = await vite.ssrLoadModule('/src/db/database.ts');
  ({ useStore } = await vite.ssrLoadModule('/src/store/store.ts'));
  const { createSession } = await vite.ssrLoadModule('/src/store/store.ts');
  const { MAX_IDENTICAL_TOOL_CALLS } = await vite.ssrLoadModule('/src/core/toolDefinitions.ts');
  globalThis.window = {
    location: { origin: 'http://localhost:5173' },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
  };

  await initDatabase();
  assert.equal((await db.settings.get(1)).yoloMode, false, 'New installations must require approval');
  const legacy = { ...await db.settings.get(1) };
  delete legacy.yoloMode;
  await db.settings.put(legacy);
  await initDatabase();
  assert.equal((await db.settings.get(1)).yoloMode, false, 'Existing installations must remain opt-in');
  await db.settings.update(1, { yoloMode: true });
  await initDatabase();
  assert.equal((await db.settings.get(1)).yoloMode, true, 'Initialization must preserve an enabled setting');
  await db.settings.update(1, { yoloMode: false });
  scenarios++;

  await useStore.getState().init();
  assert.equal(startupAttempts, 4, 'Startup must tolerate a persistence service that is still recovering');
  const providerId = await db.providers.add({
    name: 'Test provider', baseUrl: 'https://model.test/v1/', apiKey: '',
    isEnabled: true, cachedModelsCsv: 'test-model', createdAt: Date.now(),
  });
  await useStore.getState().setSettings({ defaultProviderId: providerId, defaultModel: 'test-model' });
  const keeper = await db.npcs.filter((npc) => npc.isTavernKeeper).first();
  const targetId = await db.npcs.add({ ...keeper, id: undefined, name: 'Approval target',
    prompt: 'Original prompt', isBuiltIn: false, isTavernKeeper: false });
  await db.tools.add({ name: 'test_shell_tool', isBuiltIn: false,
    jsonContent: JSON.stringify({ type: 'function', function: { name: 'test_shell_tool',
      description: 'Test generated Shell tool', parameters: { type: 'object', properties: {} } } }),
    executionJson: JSON.stringify({ type: 'shell', script: 'node --version' }),
    createdAt: Date.now() });
  await db.npcs.update(keeper.id, { enabledToolNames: [...keeper.enabledToolNames, 'test_shell_tool'] });
  const sessionId = await createSession('NPC', { associatedId: keeper.id, enableGreeting: false });
  useStore.setState({ activeSessionId: sessionId });
  unsubscribe = useStore.subscribe((state) => {
    if (state.pendingConfirmation) confirmations.push(state.pendingConfirmation);
  });
  const update = (prompt) => toolResponse('update_character', { name: 'Approval target', prompt });

  // Missing values also fail closed before the database migration has run.
  const missingSetting = { ...useStore.getState().settings };
  delete missingSetting.yoloMode;
  useStore.setState({ settings: missingSetting });
  let turn = startConversation(update('Must be rejected'));
  assert.equal((await waitForConfirmation()).toolName, 'update_character');
  useStore.getState().resolveConfirmation(false);
  await finish(turn);
  assert.equal((await db.npcs.get(targetId)).prompt, 'Original prompt');
  scenarios++;

  await useStore.getState().setSettings({ yoloMode: false });
  turn = startConversation(update('Manually approved'));
  await waitForConfirmation();
  useStore.getState().resolveConfirmation(true);
  await finish(turn);
  assert.equal((await db.npcs.get(targetId)).prompt, 'Manually approved');
  scenarios++;

  // Enabling YOLO also resolves a tool request that is already waiting.
  turn = startConversation(update('Approved after enabling'));
  await waitForConfirmation();
  await useStore.getState().setSettings({ yoloMode: true });
  await finish(turn);
  assert.equal((await db.npcs.get(targetId)).prompt, 'Approved after enabling');
  assert.equal((await db.settings.get(1)).yoloMode, true, 'The setting must persist in IndexedDB');
  scenarios++;

  await finish(startConversation(update('Automatically approved')));
  assert.equal((await db.npcs.get(targetId)).prompt, 'Automatically approved');
  assert.equal(confirmations.length, 0, 'YOLO must not open a tool confirmation');
  scenarios++;

  await useStore.getState().setSettings({ yoloMode: false });
  const installRequest = () => toolResponse('install_skill', { source: 'owner/repo', skill: 'demo-skill' });
  turn = startConversation(installRequest());
  const installConfirmation = await waitForConfirmation();
  assert.equal(installConfirmation.toolName, 'install_skill');
  assert.equal(installConfirmation.kind, 'skill_install');
  assert.match(installConfirmation.message, /npx skills add owner\/repo --skill demo-skill -g --agent universal -y/);
  assert.equal(JSON.parse(installConfirmation.argsJson).global, undefined);
  useStore.getState().resolveConfirmation(false);
  await finish(turn);
  assert.equal(skillInstalls.length, 0, 'Rejected Skill installation must not run the CLI');

  turn = startConversation(installRequest());
  await waitForConfirmation();
  useStore.getState().resolveConfirmation(true);
  await finish(turn);
  assert.equal(skillInstalls.length, 1);
  assert.equal(skillInstalls[0].source, 'owner/repo');
  assert.equal(skillInstalls[0].skill, 'demo-skill');
  assert.equal(skillMounts.length, 1, 'Installed Skill must be mounted into the session workspace');
  assert.equal(skillMounts[0].installPath, 'agents-user.demo-skill');
  scenarios++;

  const uninstallRequest = () => toolResponse('uninstall_skill', { name: 'demo-skill' });
  turn = startConversation(uninstallRequest());
  const uninstallConfirmation = await waitForConfirmation();
  assert.equal(uninstallConfirmation.toolName, 'uninstall_skill');
  assert.equal(uninstallConfirmation.kind, 'skill_uninstall');
  assert.match(uninstallConfirmation.message, /agents\/user\/demo-skill/);
  useStore.getState().resolveConfirmation(false);
  await finish(turn);
  assert.equal(skillRemovals.length, 0, 'Rejected Skill uninstallation must not run the CLI');

  turn = startConversation(uninstallRequest());
  await waitForConfirmation();
  useStore.getState().resolveConfirmation(true);
  await finish(turn);
  assert.equal(skillRemovals.length, 1);
  assert.equal(skillRemovals[0].qualifiedName, 'agents/user/demo-skill');
  assert.equal(skillUnmounts.length, 1, 'Uninstalled Skill must be removed from the session workspace');
  assert.equal(skillUnmounts[0].installPath, 'agents-user.demo-skill');
  scenarios++;

  await useStore.getState().setSettings({ yoloMode: true });
  await finish(startConversation(installRequest()));
  assert.equal(confirmations.length, 0, 'YOLO must auto-approve Skill installation');
  assert.equal(skillInstalls.length, 2, 'YOLO-approved Skill installation must run the CLI');
  assert.equal(skillMounts.length, 2, 'YOLO-approved install must also mount the Skill');
  await finish(startConversation(uninstallRequest()));
  assert.equal(confirmations.length, 0, 'YOLO must auto-approve Skill uninstallation');
  assert.equal(skillRemovals.length, 2, 'YOLO-approved Skill uninstallation must run the CLI');
  assert.equal(skillUnmounts.length, 2, 'YOLO-approved uninstall must also unmount the Skill');
  scenarios++;

  for (const name of ['run_shell_script', 'test_shell_tool']) {
    const before = shellExecutions.length;
    await finish(startConversation(toolResponse(name, { script: 'node --version' })));
    const results = await db.messages.where('sessionId').equals(sessionId).toArray();
    assert.equal(confirmations.length, 0, `${name} must be approved without a dialog`);
    assert.equal(shellExecutions.length, before + 1,
      `${name} must execute exactly once: ${results.filter((message) => message.role === 'tool').at(-1)?.content}`);
    assert.equal(shellApprovals.length, shellExecutions.length, 'Shell approval must use the normal approval endpoint');
    assert.ok(results.some((message) => message.role === 'tool' && message.content === 'v22.0.0'));
    scenarios++;
  }

  // Check the live setting on each tool call, including within the same turn.
  turn = startConversation(update('First tool approved'), async () => {
    await useStore.getState().setSettings({ yoloMode: false });
    return update('Second tool must be rejected');
  });
  await waitForConfirmation();
  useStore.getState().resolveConfirmation(false);
  await finish(turn);
  assert.equal((await db.npcs.get(targetId)).prompt, 'First tool approved');
  assert.equal((await db.settings.get(1)).yoloMode, false);
  scenarios++;

  const before = shellApprovals.length;
  turn = startConversation(toolResponse('run_shell_script', { script: 'node --version' }));
  assert.equal((await waitForConfirmation()).toolName, 'run_shell_script');
  useStore.getState().resolveConfirmation(false);
  await finish(turn);
  assert.equal(shellApprovals.length, before, 'Rejected Shell requests must not be approved');
  scenarios++;

  await useStore.getState().setSettings({ yoloMode: true });
  turn = startConversation(...Array.from({ length: MAX_IDENTICAL_TOOL_CALLS + 1 }, () => update('Repeated tool')));
  assert.equal((await waitForConfirmation()).kind, 'limit', 'YOLO must retain Agent execution limits');
  await useStore.getState().setSettings({ yoloMode: true });
  assert.equal(useStore.getState().pendingConfirmation?.kind, 'limit', 'Settings updates must not approve a limit request');
  useStore.getState().resolveConfirmation(false);
  await finish(turn);
  scenarios++;

  console.log(`YOLO mode integration tests passed (${scenarios} scenarios)`);
} finally {
  useStore?.getState().resolveConfirmation(false);
  useStore?.getState().stopStreaming();
  unsubscribe?.();
  db?.close();
  globalThis.fetch = originalFetch;
  await vite.close();
}
