import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const port = 20000 + Math.floor(Math.random() * 1000);
const token = `test-token-${process.pid}`;
const dataDir = mkdtempSync(join(tmpdir(), 'tavern-harness-data-'));
const projectDir = mkdtempSync(join(tmpdir(), 'tavern-harness-project-'));
const homeDir = mkdtempSync(join(tmpdir(), 'tavern-harness-home-'));
const fakeBin = mkdtempSync(join(tmpdir(), 'tavern-harness-fake-bin-'));
const canUseFakeCli = process.platform !== 'win32';
if (canUseFakeCli) {
  const fakeNpx = join(fakeBin, 'npx');
  writeFileSync(fakeNpx, [
    '#!/bin/sh',
    'printf "%s\\n" "$@" > "$TAVERN_HARNESS_DATA_DIR/npx-args.log"',
    'if [ "$3" = "remove" ]; then',
    '  rm -rf "$HOME/.agents/skills/$4" "$TAVERN_HARNESS_PROJECT_DIR/.agents/skills/$4"',
    '  exit 0',
    'fi',
    'mkdir -p "$HOME/.agents/skills/cli-demo"',
    'cat > "$HOME/.agents/skills/cli-demo/SKILL.md" <<\'EOF\'',
    '---',
    'name: cli-demo',
    'version: 1.0.0',
    'description: CLI demo',
    '---',
    '',
    '# CLI Demo',
    'EOF',
    'printf \'[{"name":"cli-demo","status":"installed","path":"%s"}]\' "$HOME/.agents/skills/cli-demo"',
    '',
  ].join('\n'));
  chmodSync(fakeNpx, 0o755);
}
const isolatedEnv = {
  TAVERN_HARNESS_PROJECT_DIR: projectDir,
  HOME: homeDir,
  USERPROFILE: homeDir,
  XDG_CONFIG_HOME: join(homeDir, '.config'),
  ...(canUseFakeCli ? { PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ''}` } : {}),
};
const comfyPort = port + 1000;
const server = spawn(process.execPath, ['persistence-server.mjs', String(port)], {
  cwd: root,
  stdio: 'ignore',
  env: {
    ...process.env,
    ...isolatedEnv,
    NODE_ENV: 'test',
    PERSISTENCE_SERVICE_TOKEN: token,
    TAVERN_HARNESS_DATA_DIR: dataDir,
    COMFY_CLOUD_BASE_URL: `http://127.0.0.1:${comfyPort}`,
  },
});
const comfyRequests = [];
const comfyServer = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${comfyPort}`);
  comfyRequests.push({ method: req.method, pathname: url.pathname, search: url.search, apiKey: req.headers['x-api-key'] });
  if (url.pathname === '/prompt') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    comfyRequests.at(-1).body = JSON.parse(raw);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ prompt_id: 'comfy-test' }));
  } else if (url.pathname === '/history/comfy-test') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ 'comfy-test': { outputs: { 9: { images: [{ filename: 'result.png', subfolder: '', type: 'output' }] } } } }));
  } else if (url.pathname === '/view') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from('mock-image'));
  } else {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => comfyServer.listen(comfyPort, '127.0.0.1', resolve));

async function request(path, body = {}, method = 'POST') {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Persistence-Service-Token': token,
    },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

try {
  let health;
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      health = await request('/health', {}, 'GET');
      if (health.status === 200) break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  assert.equal(health?.status, 200, 'persistence service must start');
  const initialSettings = await request('/records/get', { collection: 'settings', key: '1' });
  assert.equal(initialSettings.body.record, null, 'A second browser can observe an unseeded database without crashing');

  // Control endpoints (lock/status) have a much smaller body cap than record writes.
  const oversizedControl = await request('/lock/status', { clientId: 'x'.repeat(1_100_000) });
  assert.equal(oversizedControl.status, 413, 'oversized control request bodies must be rejected');

  const clientA = 'browser-a';
  const clientB = 'browser-b';
  assert.equal((await request('/lock/acquire/', { clientId: clientA })).status, 200);
  assert.equal((await request('/lock/status', { clientId: clientA })).body.lock.writable, true);
  assert.equal((await request('/lock/acquire', { clientId: clientB })).status, 423);
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'settings', key: '1', value: { themeMode: 'dark' } })).status, 423);
  const takeover = await request('/lock/takeover/', { clientId: clientB });
  assert.equal(takeover.status, 200);
  assert.equal(takeover.body.lock.writable, true);
  assert.equal((await request('/lock/status', { clientId: clientB })).body.lock.writable, true);
  assert.equal((await request('/lock/status', { clientId: clientA })).body.lock.writable, false);
  assert.equal((await request('/records/put', { clientId: clientA, collection: 'settings', key: '1', value: { themeMode: 'light' } })).status, 423);
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'settings', key: '1', value: { themeMode: 'dark' } })).status, 200);
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'uiState', key: 'welcome-completed', value: { key: 'welcome-completed', value: '1' } })).status, 200);
  assert.equal((await request('/records/bulk-update', {
    clientId: clientB,
    collection: 'settings',
    updates: [{ key: '1', changes: { themeMode: 'system' } }],
  })).status, 200);
  assert.equal((await request('/records/get', { collection: 'settings', key: '1' })).body.record.value.themeMode, 'system');

  // The same payload as the oversized control request is valid for a record write (images / attachments).
  const largeRecord = await request('/records/put', {
    clientId: clientB,
    collection: 'sessions',
    key: 'large-record',
    value: { content: 'x'.repeat(1_100_000) },
  });
  assert.equal(largeRecord.status, 200, 'record writes must use the larger body cap');

  const firstId = await request('/records/allocate-id', { clientId: clientB, collection: 'sessions' });
  const secondId = await request('/records/allocate-id', { clientId: clientB, collection: 'sessions' });
  assert.deepEqual([firstId.body.id, secondId.body.id], [1, 2]);
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'sessions', key: String(firstId.body.id), value: { id: firstId.body.id } })).status, 200);
  assert.equal((await request('/records/allocate-id', { clientId: clientB, collection: 'sessions' })).body.id, 3);
  assert.equal((await request('/records/allocate-id', { clientId: clientA, collection: 'sessions' })).status, 423);

  const record = await request('/records/get', { collection: 'settings', key: '1' });
  assert.deepEqual(record.body.record.value, { themeMode: 'system' });
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'providers', key: '1', value: { id: 1, name: 'Primary provider' } })).status, 200);
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'npcs', key: '1', value: { id: 1, name: 'Keeper' } })).status, 200);
  const snapshot = await request('/startup/snapshot', { clientId: clientB });
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.body.lock.writable, true);
  assert.deepEqual(snapshot.body.collections.settings.map((record) => record.value), [{ themeMode: 'system' }]);
  assert.deepEqual(snapshot.body.collections.uiState.map((record) => record.value), [{ key: 'welcome-completed', value: '1' }]);
  assert.deepEqual(snapshot.body.collections.providers.map((record) => record.value), [{ id: 1, name: 'Primary provider' }]);
  assert.deepEqual(snapshot.body.collections.voiceProviders, []);
  assert.deepEqual(snapshot.body.collections.imageProviders, []);
  assert.deepEqual(snapshot.body.collections.npcs.map((record) => record.value), [{ id: 1, name: 'Keeper' }]);
  assert.deepEqual(snapshot.body.collections.skills, []);
  assert.deepEqual(snapshot.body.collections.skillTools, []);
  assert.equal(snapshot.body.collections.sessions.length, 2);
  assert.deepEqual(snapshot.body.collections.sessions.map((record) => record.value.id), [1, undefined]);

  const skillMarkdown = `---\nname: test-translator\nversion: 1.0.0\ndescription: Translate test files\nactivation:\n  mode: auto\npermissions:\n  - workspace.read\nrequires:\n  tools:\n    - file_read\n---\n\n# Workflow\n\nRead and translate the input.\n`;
  const contributedSkillMarkdown = `---\nname: contributed-runtime\nversion: 1.0.0\ndescription: Contributed runtime test\npermissions:\n  - network.public\n---\n\n# Workflow\n\nCall the contributed tool.\n`;
  const contributedManifest = JSON.stringify({ schemaVersion: 1, entry: 'SKILL.md', contributes: { tools: ['tools/definitions.json'] } });
  const contributedDefinitions = JSON.stringify({ tools: [{ type: 'function', function: { name: 'fetch-page', description: 'Fetch page', parameters: { type: 'object', properties: {} } }, execution: { type: 'http_get', url: 'https://example.com' } }] });
  const binaryAsset = Buffer.from([0, 255, 1, 2]);
  const contributedInspection = await request('/skills/inspect', { source: { type: 'package', files: [
    { path: 'SKILL.md', contentBase64: Buffer.from(contributedSkillMarkdown).toString('base64') },
    { path: 'manifest.json', contentBase64: Buffer.from(contributedManifest).toString('base64') },
    { path: 'tools/definitions.json', contentBase64: Buffer.from(contributedDefinitions).toString('base64') },
    { path: 'scripts/helper.sh', contentBase64: Buffer.from('#!/bin/sh\necho ok\n').toString('base64') },
    { path: 'references/guide.md', contentBase64: Buffer.from('Use the helper.').toString('base64') },
    { path: 'assets/icon.bin', contentBase64: binaryAsset.toString('base64') },
  ] } });
  assert.equal(contributedInspection.status, 200);
  const contributedInstall = await request('/skills/install', {
    clientId: clientB,
    inspectionId: contributedInspection.body.inspection.inspectionId,
    integrityHash: contributedInspection.body.inspection.integrityHash,
  });
  assert.equal(contributedInstall.status, 200);
  const installedPackageRoot = join(dataDir, 'skills', contributedInstall.body.skill.installPath);
  assert.equal(readFileSync(join(installedPackageRoot, 'scripts/helper.sh'), 'utf8'), '#!/bin/sh\necho ok\n');
  assert.equal(readFileSync(join(installedPackageRoot, 'references/guide.md'), 'utf8'), 'Use the helper.');
  assert.deepEqual(readFileSync(join(installedPackageRoot, 'assets/icon.bin')), binaryAsset);
  const contributedSnapshot = await request('/startup/snapshot', { clientId: clientB });
  assert.equal(contributedSnapshot.body.collections.skillTools.length, 1);
  assert.equal(contributedSnapshot.body.collections.skillTools[0].value.source, 'contributed');
  assert.equal(contributedSnapshot.body.collections.skillTools[0].value.toolName, 'skill_local_contributed-runtime_fetch-page');
  assert.equal((await request('/skills/remove', { clientId: clientB, qualifiedName: 'local/contributed-runtime' })).status, 200);
  const removedContributedSnapshot = await request('/startup/snapshot', { clientId: clientB });
  assert.deepEqual(removedContributedSnapshot.body.collections.skillTools, [], 'uninstall must remove contributed tool bindings');
  const inspected = await request('/skills/inspect', { source: { type: 'markdown', content: skillMarkdown } });
  assert.equal(inspected.status, 200);
  assert.equal(inspected.body.inspection.qualifiedName, 'local/test-translator');
  assert.equal(inspected.body.inspection.permissions[0], 'workspace.read');
  assert.equal((await request('/skills/install', {
    clientId: clientB,
    inspectionId: inspected.body.inspection.inspectionId,
    integrityHash: 'sha256-wrong',
  })).status, 409, 'install must verify the inspected content hash');
  const reinspected = await request('/skills/inspect', { source: { type: 'markdown', content: skillMarkdown } });
  const installed = await request('/skills/install', {
    clientId: clientB,
    inspectionId: reinspected.body.inspection.inspectionId,
    integrityHash: reinspected.body.inspection.integrityHash,
  });
  assert.equal(installed.status, 200);
  assert.equal(installed.body.skill.enabled, true, 'new Skills must support explicit manual use');
  assert.equal(installed.body.skill.instructionChars, reinspected.body.inspection.instructionChars);
  assert.equal(installed.body.skill.estimatedTokens, reinspected.body.inspection.estimatedTokens);
  assert.equal(installed.body.skill.activationMode, 'manual', 'automatic discovery must start off');
  assert.equal(installed.body.skill.trustState, 'user-approved');
  const loaded = await request('/skills/content', { qualifiedName: 'local/test-translator' });
  assert.match(loaded.body.content, /Read and translate/);
  const autoDiscovered = await request('/skills/update', { clientId: clientB, qualifiedName: 'local/test-translator', activationMode: 'auto' });
  assert.equal(autoDiscovered.body.skill.activationMode, 'auto');
  const manualOnly = await request('/skills/update', { clientId: clientB, qualifiedName: 'local/test-translator', activationMode: 'manual' });
  assert.equal(manualOnly.body.skill.activationMode, 'manual');
  assert.equal((await request('/skills/update', { clientId: clientB, qualifiedName: 'local/test-translator', enabled: false })).body.skill.enabled, true, 'public updates cannot make an installed Skill unavailable');
  assert.equal((await request('/skills/update', { clientId: clientB, qualifiedName: 'local/test-translator', activationMode: 'disabled' })).status, 400);
  const duplicateInspection = (await request('/skills/inspect', { source: { type: 'markdown', content: skillMarkdown } })).body.inspection;
  assert.equal((await request('/skills/install', {
    clientId: clientB,
    inspectionId: duplicateInspection.inspectionId,
    integrityHash: duplicateInspection.integrityHash,
  })).status, 409, 'duplicate qualifiedName must be rejected');
  assert.equal((await request('/skills/remove', { clientId: clientB, qualifiedName: 'local/test-translator' })).status, 200);
  assert.deepEqual((await request('/skills/list')).body.skills, []);

  const standardDirectory = join(projectDir, '.agents', 'skills', 'standard-demo');
  mkdirSync(standardDirectory, { recursive: true });
  writeFileSync(join(standardDirectory, 'SKILL.md'), `---\nname: standard-demo\nversion: 1.0.0\ndescription: Standard demo\n---\n\n# Standard Workflow\n`);
  const standardList = await request('/skills/list');
  const standardSkill = standardList.body.skills.find((skill) => skill.qualifiedName === 'agents/project/standard-demo');
  assert.ok(standardSkill, 'standard .agents/skills folders must be discovered');
  assert.equal(standardSkill.sourceType, 'standard');
  assert.equal(standardSkill.activationMode, 'manual');
  const standardContent = await request('/skills/content', { qualifiedName: 'agents/project/standard-demo' });
  assert.equal(standardContent.status, 200);
  assert.match(standardContent.body.content, /Standard Workflow/);
  assert.equal((await request('/skills/update', { clientId: clientB, qualifiedName: 'agents/project/standard-demo', activationMode: 'auto' })).body.skill.activationMode, 'auto');
  const standardSnapshot = await request('/startup/snapshot', { clientId: clientB });
  assert.ok(standardSnapshot.body.collections.skills.some((entry) => entry.value.qualifiedName === 'agents/project/standard-demo'));
  if (canUseFakeCli) {
    assert.equal((await request('/skills/remove', { clientId: clientB, qualifiedName: 'agents/project/standard-demo' })).status, 200);
    const projectRemoveArgs = readFileSync(join(dataDir, 'npx-args.log'), 'utf8').split('\n').filter(Boolean);
    assert.deepEqual(projectRemoveArgs, ['--yes', 'skills', 'remove', 'standard-demo', '--agent', 'universal', '-y']);
  } else {
    rmSync(standardDirectory, { recursive: true, force: true });
  }
  assert.equal(existsSync(standardDirectory), false, 'uninstalled standard Skill must be removed from disk');
  assert.equal((await request('/skills/list')).body.skills.some((skill) => skill.qualifiedName === 'agents/project/standard-demo'), false);

  assert.equal((await request('/skills/install-cli', { clientId: clientB, source: '/tmp/local-skill' })).status, 400);
  assert.equal((await request('/skills/install-cli', { clientId: clientB, source: 'owner/repo --force' })).status, 400);
  if (canUseFakeCli) {
    const cliInstall = await request('/skills/install-cli', { clientId: clientB, source: 'owner/repo', skill: 'cli-demo' });
    assert.equal(cliInstall.status, 200, JSON.stringify(cliInstall.body));
    assert.deepEqual(cliInstall.body.installed, ['cli-demo']);
    assert.equal(cliInstall.body.command, 'npx skills add owner/repo --skill cli-demo -g --agent universal -y');
    const cliArgs = readFileSync(join(dataDir, 'npx-args.log'), 'utf8').split('\n').filter(Boolean);
    assert.deepEqual(cliArgs, [
      '--yes', 'skills', 'add', 'owner/repo',
      '--skill', 'cli-demo',
      '-g',
      '--agent', 'universal', '-y', '--json',
    ]);
    const cliInstalled = (await request('/skills/list')).body.skills.find((skill) => skill.qualifiedName === 'agents/user/cli-demo');
    assert.equal(cliInstalled?.sourceType, 'standard');
    assert.equal(cliInstalled?.activationMode, 'manual');
    assert.equal((await request('/skills/remove', { clientId: clientB, qualifiedName: 'agents/user/cli-demo' })).status, 200);
    const userRemoveArgs = readFileSync(join(dataDir, 'npx-args.log'), 'utf8').split('\n').filter(Boolean);
    assert.deepEqual(userRemoveArgs, ['--yes', 'skills', 'remove', 'cli-demo', '-g', '--agent', 'universal', '-y']);
    assert.equal(existsSync(join(homeDir, '.agents', 'skills', 'cli-demo')), false);
    assert.equal((await request('/skills/list')).body.skills.some((skill) => skill.qualifiedName === 'agents/user/cli-demo'), false);
  }

  assert.equal((await request('/voice/synthesize', { providerId: 99, voiceId: 'stella', text: 'hello' })).status, 404);
  assert.equal((await request('/voice/synthesize', { providerId: 0, voiceId: 'stella', text: 'hello' })).status, 400);
  assert.equal((await request('/voice/preview', { kind: 'unknown', apiKey: 'secret', voiceId: 'stella', text: 'hello' })).status, 400);
  assert.equal((await request('/voice/preview', { kind: 'deepseek', apiKey: 'secret', voiceId: 'longanlingxin', text: 'hello' })).status, 400);
  assert.equal((await request('/voice/preview', { kind: 'bailian', apiKey: '', voiceId: 'longanlingxin', text: 'hello' })).status, 400);

  const workflow = JSON.stringify({
    '3': { class_type: 'KSampler', inputs: { seed: 20261129, positive: ['6', 0] } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } },
    '5-sd3': { class_type: 'EmptySD3LatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: 'exported prompt' }, _meta: { title: 'Positive Prompt' } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'TavernHarness' } },
  });
  const imageProvider = { id: 1, kind: 'comfyui', apiKey: '', baseUrl: `http://127.0.0.1:${comfyPort}`, workflow, isEnabled: true, createdAt: Date.now() };
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'imageProviders', key: '1', value: imageProvider })).status, 200);
  const comfyImage = await request('/image/generate', { providerId: 1, prompt: 'a tavern', model: 'workflow', size: '512*768' });
  assert.equal(comfyImage.status, 200);
  assert.equal(comfyImage.body.mimeType, 'image/png');
  assert.deepEqual([comfyImage.body.width, comfyImage.body.height], [512, 768]);
  assert.match(comfyImage.body.dataUrl, /^data:image\/png;base64,/);
  const promptRequest = comfyRequests.find((entry) => entry.pathname === '/prompt');
  assert.equal(promptRequest.body.prompt['6'].inputs.text, 'a tavern');
  assert.deepEqual(promptRequest.body.prompt['5'].inputs, { width: 512, height: 768, batch_size: 1 });
  assert.deepEqual(promptRequest.body.prompt['5-sd3'].inputs, { width: 512, height: 768, batch_size: 1 });
  assert.equal(typeof promptRequest.body.prompt['3'].inputs.seed, 'number');
  assert.match(comfyRequests.at(-1).search, /filename=result\.png/);
  assert.equal((await request('/image/generate', { providerId: 1, prompt: 'test', model: 'other', size: '512*512' })).status, 400);
  const invalidWorkflowProvider = { ...imageProvider, id: 3, workflow: JSON.stringify({ '6': { class_type: 'SaveImage', inputs: {} } }) };
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'imageProviders', key: '3', value: invalidWorkflowProvider })).status, 200);
  assert.equal((await request('/image/generate', { providerId: 3, prompt: 'test', model: 'workflow', size: '512*512' })).status, 502);

  const cloudProvider = { id: 2, kind: 'comfyui-cloud', apiKey: 'cloud-secret', baseUrl: 'https://cloud.comfy.org', workflow, isEnabled: true, createdAt: Date.now() };
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'imageProviders', key: '2', value: cloudProvider })).status, 200);
  const cloudImage = await request('/image/generate', { providerId: 2, prompt: 'cloud tavern', model: 'workflow', size: '512*512' });
  assert.equal(cloudImage.status, 200);
  const cloudRequests = comfyRequests.slice(-3);
  assert.deepEqual(cloudRequests.map((entry) => entry.apiKey), ['cloud-secret', 'cloud-secret', 'cloud-secret']);

  const list = await request('/records/list', { collection: 'settings' });
  assert.equal(list.body.records.length, 1);
  const compressedList = await fetch(`http://127.0.0.1:${port}/records/list`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept-Encoding': 'br, gzip',
      'X-Persistence-Service-Token': token,
    },
    body: JSON.stringify({ collection: 'sessions' }),
  });
  assert.equal(compressedList.headers.get('content-encoding'), 'br', 'large record-list responses must use Brotli when supported');
  assert.equal((await compressedList.json()).records.length, 2, 'compressed responses must remain valid JSON');
  assert.equal((await request('/records/put', {
    clientId: clientB,
    collection: 'messages',
    key: '1',
    value: { id: 1, sessionId: 1, content: 'first', rawRequestBody: '{"request":true}', rawResponseBody: '{"response":true}' },
  })).status, 200);
  assert.equal((await request('/records/put', { clientId: clientB, collection: 'messages', key: '2', value: { id: 2, sessionId: 2, content: 'second' } })).status, 200);
  const sessionMessages = await request('/records/list-by-field', { collection: 'messages', field: 'sessionId', value: 1 });
  assert.deepEqual(sessionMessages.body.records.map((entry) => entry.value.content), ['first']);
  assert.equal(sessionMessages.body.records[0].value.rawLogAvailable, true);
  assert.equal(sessionMessages.body.records[0].value.rawRequestBody, null);
  assert.equal(sessionMessages.body.records[0].value.rawResponseBody, null);
  const rawLog = await request('/records/message-raw-log', { collection: 'messages', key: '1' });
  assert.deepEqual(rawLog.body.rawLog, { rawRequestBody: '{"request":true}', rawResponseBody: '{"response":true}' });
  assert.equal((await request('/records/list-by-field', { collection: 'messages', field: '$.sessionId', value: 1 })).status, 400);

  assert.equal((await request('/lock/acquire', { clientId: clientA })).status, 423);
  assert.equal((await request('/records/delete', { clientId: clientB, collection: 'settings', key: '1' })).status, 200);
  assert.equal((await request('/records/get', { collection: 'settings', key: '1' })).body.record, null);

  const stopped = new Promise((resolve) => server.once('exit', resolve));
  server.kill('SIGTERM');
  await stopped;
  const restarted = spawn(process.execPath, ['persistence-server.mjs', String(port)], {
    cwd: root,
    stdio: 'ignore',
    env: { ...process.env, ...isolatedEnv, PERSISTENCE_SERVICE_TOKEN: token, TAVERN_HARNESS_DATA_DIR: dataDir },
  });
  try {
    health = undefined;
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        health = await request('/health', {}, 'GET');
        if (health.status === 200) break;
      } catch {
        health = undefined;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.equal(health?.status, 200, 'restarted persistence service must start');
    const restartedSnapshot = await request('/startup/snapshot', { clientId: clientA });
    assert.equal(restartedSnapshot.status, 200);
    assert.equal(restartedSnapshot.body.lock.writable, true, 'a clean service restart must not retain a stale browser lock');
    assert.deepEqual(restartedSnapshot.body.collections.uiState.map((record) => record.value), [{ key: 'welcome-completed', value: '1' }]);
  } finally {
    restarted.kill('SIGTERM');
  }
} finally {
  server.kill('SIGTERM');
  await new Promise((resolve) => comfyServer.close(resolve));
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(homeDir, { recursive: true, force: true });
  rmSync(fakeBin, { recursive: true, force: true });
}
