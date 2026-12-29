import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const IS_WIN = process.platform === 'win32';
const root = fileURLToPath(new URL('..', import.meta.url));
/** 嵌入命令脚本的绝对路径统一转成前斜杠（Windows 反斜杠会被命令分词器当作转义符） */
const forward = (p) => p.replace(/\\/g, '/');
const serverSource = readFileSync(join(root, 'sandbox-server.mjs'), 'utf8');
assert.doesNotMatch(serverSource, /cmd(?:\.exe)?[^\n]*['"]\/c['"]/, 'the service must not execute commands through cmd /c');
let port;
const serviceToken = `test-token-${process.pid}`;
const approvalToken = `test-approval-token-${process.pid}`;
const fakeBin = mkdtempSync(join(tmpdir(), 'command-service-path-'));
const runtimeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'tavern-harness-runtime-')));
const workspaceRoot = realpathSync(mkdtempSync(join(tmpdir(), 'tavern-harness-workspace-')));
const dataRoot = realpathSync(mkdtempSync(join(tmpdir(), 'tavern-harness-data-')));
const standardProjectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'tavern-harness-standard-project-')));
const mountedSkill = 'local.test-skill';
const bulkMountedSkill = 'local.bulk-skill';
const mountedStandardSkill = 'agents-project.standard-test';
mkdirSync(join(dataRoot, 'skills', mountedSkill, 'references'), { recursive: true });
writeFileSync(join(dataRoot, 'skills', mountedSkill, 'SKILL.md'), '# Test Skill\n');
writeFileSync(join(dataRoot, 'skills', mountedSkill, 'references', 'guide.md'), 'read-only guide\n');
mkdirSync(join(dataRoot, 'skills', bulkMountedSkill, 'references'), { recursive: true });
writeFileSync(join(dataRoot, 'skills', bulkMountedSkill, 'SKILL.md'), '# Bulk Skill\n');
writeFileSync(join(dataRoot, 'skills', bulkMountedSkill, 'references', 'guide.md'), 'bulk guide\n');
mkdirSync(join(standardProjectRoot, '.agents', 'skills', 'standard-test'), { recursive: true });
writeFileSync(join(standardProjectRoot, '.agents', 'skills', 'standard-test', 'SKILL.md'), '---\nname: standard-test\nversion: 1.0.0\ndescription: Standard test\n---\n\n# Standard Skill\n');
writeFileSync(join(fakeBin, 'echo'), '#!/bin/sh\nprintf "PATH_HIJACKED\\n"\n');
chmodSync(join(fakeBin, 'echo'), 0o755);
const session = `confirmation-test-${process.pid}`;
const otherSession = `${session}-other`;
const createdSession = `${session}-created`;
const publicFile = `public-test-${process.pid}.txt`;
const missingPublicTarget = `missing-public-${process.pid}.txt`;
const timeoutMarker = `timeout-grandchild-${process.pid}.txt`;
const hostSecret = `host-secret-${process.pid}`;
const server = spawn(process.execPath, ['sandbox-server.mjs', '0'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    COMMAND_SERVICE_TOKEN: serviceToken,
    COMMAND_APPROVAL_TOKEN: approvalToken,
    PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ''}`,
    HOST_SECRET_SENTINEL: hostSecret,
    SSH_AUTH_SOCK: `/tmp/test-ssh-agent-${process.pid}`,
    GIT_ASKPASS: `/tmp/test-git-askpass-${process.pid}`,
    TAVERN_HARNESS_RUNTIME_DIR: runtimeRoot,
    TAVERN_HARNESS_WORKSPACE: workspaceRoot,
    TAVERN_HARNESS_DATA_DIR: dataRoot,
    TAVERN_HARNESS_PROJECT_DIR: standardProjectRoot,
  },
});
let serverStderr = '';
server.stderr.setEncoding('utf8');
server.stderr.on('data', (chunk) => {
  serverStderr += chunk;
});
server.once('exit', (code, signal) => {
  if (code !== 0 && !signal) process.stderr.write(`sandbox service exited with ${code}: ${serverStderr}`);
});

async function post(payload) {
  const response = await fetch(`http://127.0.0.1:${port}/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify(payload),
  });
  return response.json();
}

async function previewRead(payload) {
  const response = await fetch(`http://127.0.0.1:${port}/preview_read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json() };
}

async function approve(confirmationRequestId, token = approvalToken) {
  const response = await fetch(`http://127.0.0.1:${port}/approve`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Command-Service-Token': serviceToken,
      'X-Command-Approval-Token': token,
    },
    body: JSON.stringify({ confirmationRequestId }),
  });
  return { status: response.status, body: await response.json() };
}

async function waitUntilReady() {
  let lastFailure = 'lock file was not created';
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const lockValue = Number(readFileSync(join(runtimeRoot, '.sandbox-port'), 'utf8'));
      if (Number.isInteger(lockValue) && lockValue > 0 && lockValue <= 65535) port = lockValue;
      else lastFailure = `invalid lock file port ${lockValue}`;
    } catch {
      await delay(50);
      continue;
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/exec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (response.status === 401) return;
      lastFailure = `unexpected readiness status ${response.status}`;
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
    }
    await delay(50);
  }
  throw new Error(`local command service did not start: ${lastFailure}${serverStderr ? `; stderr: ${serverStderr.trim()}` : ''}`);
}

try {
  await waitUntilReady();

  const unauthorizedResponse = await fetch(`http://127.0.0.1:${port}/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ script: 'echo unauthorized' }),
  });
  assert.equal(unauthorizedResponse.status, 401, 'direct requests without the proxy token must be rejected');

  const missingExecSession = await post({ script: 'echo unauthorized-root' });
  assert.equal(missingExecSession.ok, false);
  assert.match(missingExecSession.message, /A valid session workspace is required/);

  const missingFileSessionResponse = await fetch(`http://127.0.0.1:${port}/file_list`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: '{}',
  });
  const missingFileSession = await missingFileSessionResponse.json();
  assert.equal(missingFileSessionResponse.status, 400);
  assert.equal(missingFileSession.ok, false);
  assert.match(missingFileSession.message, /A valid session workspace is required/);

  const sessionCreateResponse = await fetch(`http://127.0.0.1:${port}/session_create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: createdSession }),
  });
  const sessionCreate = await sessionCreateResponse.json();
  assert.equal(sessionCreateResponse.status, 200);
  assert.equal(sessionCreate.ok, true);
  assert.equal(existsSync(join(workspaceRoot, createdSession, 'public')), false, 'session_create must not add a public symlink');

  const skillMountResponse = await fetch(`http://127.0.0.1:${port}/skill_mount`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: createdSession, installPath: mountedSkill }),
  });
  const skillMount = await skillMountResponse.json();
  assert.equal(skillMountResponse.status, 200);
  assert.equal(skillMount.ok, true);
  assert.equal(readFileSync(join(workspaceRoot, createdSession, 'skills', mountedSkill, 'references', 'guide.md'), 'utf8'), 'read-only guide\n');

  const mountedSkillRead = await post({ session: createdSession, script: `cat skills/${mountedSkill}/references/guide.md` });
  assert.equal(mountedSkillRead.ok, true);
  assert.equal(mountedSkillRead.output, 'read-only guide');

  const workspaceVariable = await post({
    session: createdSession,
    script: `cd skills/${mountedSkill}/references && printf '%s' "$WORKSPACE"`,
  });
  assert.equal(workspaceVariable.ok, true);
  assert.equal(workspaceVariable.output.replace(/\\/g, '/'), forward(join(workspaceRoot, createdSession)));

  const skillsVariable = await post({
    session: createdSession,
    script: `cat "$SKILLS_DIR/${mountedSkill}/references/guide.md"`,
  });
  assert.equal(skillsVariable.ok, true);
  assert.equal(skillsVariable.output, 'read-only guide');

  const skillVariable = await post({
    session: createdSession,
    skillInstallPath: mountedSkill,
    script: 'cat "${SKILL_DIR}/references/guide.md"',
  });
  assert.equal(skillVariable.ok, true);
  assert.equal(skillVariable.output, 'read-only guide');

  const unavailableSkillVariable = await post({ session: createdSession, script: 'cat "$SKILL_DIR/SKILL.md"' });
  assert.equal(unavailableSkillVariable.ok, false);
  assert.equal(unavailableSkillVariable.message, '$SKILL_DIR is unavailable outside a Skill execution context');

  for (const script of [
    'npx skills add owner/repo -g -a cline',
    'npx --yes skills add owner/repo --agent universal -y',
    'npm exec --yes -- skills add owner/repo',
    'pnpm dlx skills add owner/repo',
    'skills remove demo',
  ]) {
    const blocked = await post({ session: createdSession, script });
    assert.equal(blocked.ok, false, script);
    assert.equal(blocked.needConfirm, undefined, `${script} must be rejected before confirmation`);
    assert.match(blocked.message, /install_skill/, script);
  }
  const readOnlySkills = await post({ session: createdSession, script: 'npx skills list' });
  assert.equal(readOnlySkills.ok, false, 'non-allowlisted read-only skills commands still require confirmation');
  assert.equal(readOnlySkills.needConfirm, true);

  const standardMountResponse = await fetch(`http://127.0.0.1:${port}/skill_mount`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: createdSession, installPath: mountedStandardSkill }),
  });
  const standardMount = await standardMountResponse.json();
  assert.equal(standardMountResponse.status, 200);
  assert.equal(standardMount.ok, true);
  assert.match(readFileSync(join(workspaceRoot, createdSession, 'skills', mountedStandardSkill, 'SKILL.md'), 'utf8'), /Standard Skill/);
  const standardVariable = await post({ session: createdSession, skillInstallPath: mountedStandardSkill, script: 'cat "${SKILL_DIR}/SKILL.md"' });
  assert.equal(standardVariable.ok, true);
  assert.match(standardVariable.output, /Standard Skill/);

  for (const script of ['echo "$HOME"', 'echo "${WORKSPACE:-fallback}"', 'echo "${!WORKSPACE}"']) {
    const unsupportedVariable = await post({ session: createdSession, script });
    assert.equal(unsupportedVariable.ok, false);
    assert.match(unsupportedVariable.message, /Unknown or unsupported variable|Unsupported variable expression/);
  }

  const variableAssignment = await post({ session: createdSession, script: 'NAME=WORKSPACE' });
  assert.equal(variableAssignment.ok, false);
  assert.equal(variableAssignment.message, 'Variable assignments are unsupported');

  const literalVariables = await post({
    session: createdSession,
    script: `printf '%s\\n%s' '$WORKSPACE' \\$WORKSPACE`,
  });
  assert.equal(literalVariables.ok, true);
  assert.equal(literalVariables.output, '$WORKSPACE\n$WORKSPACE');

  const tempVariable = await post({
    session: createdSession,
    script: `printf temp > "$TMPDIR/result.txt" && cat "$TMPDIR/result.txt" && printf '\\n%s' "$TMPDIR"`,
  });
  assert.equal(tempVariable.ok, true);
  const [tempOutput, tempPath] = tempVariable.output.split('\n').filter(Boolean);
  assert.equal(tempOutput, 'temp');
  assert.match(tempPath.replace(/\\/g, '/'), new RegExp(`${forward(join(workspaceRoot, createdSession, '.tmp'))}/[a-f0-9]{32}$`));
  assert.equal(existsSync(tempPath), false, 'request-scoped temporary directory must be removed after execution');

  const mountedSkillReadAfterCd = await post({
    session: createdSession,
    script: `cd skills/${mountedSkill}/references && cat guide.md`,
  });
  assert.equal(mountedSkillReadAfterCd.ok, true);
  assert.equal(mountedSkillReadAfterCd.output, 'read-only guide');

  const cdDoesNotPersistAcrossCalls = await post({ session: createdSession, script: 'pwd' });
  assert.equal(cdDoesNotPersistAcrossCalls.ok, true);
  assert.equal(cdDoesNotPersistAcrossCalls.output.replace(/\\/g, '/'), forward(join(workspaceRoot, createdSession)));

  const failedCd = await post({ session: createdSession, script: 'cd missing-directory && touch must-not-exist.txt' });
  assert.equal(failedCd.ok, false);
  assert.equal(existsSync(join(workspaceRoot, createdSession, 'must-not-exist.txt')), false);

  for (const script of ['cd .. && pwd', 'cd / && pwd', `cd skills/${mountedSkill}/references | cat`]) {
    const unsafeCd = await post({ session: createdSession, script });
    assert.equal(unsafeCd.ok, false);
  }

  const mountedSkillWriteResponse = await fetch(`http://127.0.0.1:${port}/file_write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: createdSession, path: `skills/${mountedSkill}/references/guide.md`, content: 'changed' }),
  });
  const mountedSkillWrite = await mountedSkillWriteResponse.json();
  assert.equal(mountedSkillWriteResponse.status, 400);
  assert.match(mountedSkillWrite.message, /read-only/);

  const mountedSkillShellWrite = await post({ session: createdSession, script: `echo changed > skills/${mountedSkill}/references/guide.md` });
  assert.equal(mountedSkillShellWrite.ok, false);
  assert.match(mountedSkillShellWrite.message, /read-only/);

  const skillUnmountResponse = await fetch(`http://127.0.0.1:${port}/skill_unmount`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: createdSession, installPath: mountedSkill }),
  });
  const skillUnmount = await skillUnmountResponse.json();
  assert.equal(skillUnmountResponse.status, 200);
  assert.equal(skillUnmount.ok, true);
  assert.equal(existsSync(join(workspaceRoot, createdSession, 'skills', mountedSkill)), false, 'unmount must remove the read-only Skill copy');
  const unmountedSkillRead = await post({ session: createdSession, skillInstallPath: mountedSkill, script: 'cat "$SKILL_DIR/SKILL.md"' });
  assert.equal(unmountedSkillRead.ok, false);
  assert.match(unmountedSkillRead.message, /not mounted/);
  const invalidSkillUnmountResponse = await fetch(`http://127.0.0.1:${port}/skill_unmount`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: createdSession, installPath: '../escape' }),
  });
  assert.equal(invalidSkillUnmountResponse.status, 400);
  const standardSkillUnmountResponse = await fetch(`http://127.0.0.1:${port}/skill_unmount`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: createdSession, installPath: mountedStandardSkill }),
  });
  assert.equal(standardSkillUnmountResponse.status, 200);
  assert.equal(existsSync(join(workspaceRoot, createdSession, 'skills', mountedStandardSkill)), false, 'unmount must remove standard Skill copies');

  const bulkSession = `${session}-bulk`;
  await fetch(`http://127.0.0.1:${port}/session_create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: bulkSession }),
  });
  const mountAllResponse = await fetch(`http://127.0.0.1:${port}/skill_mount_all`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ installPath: bulkMountedSkill }),
  });
  const mountAll = await mountAllResponse.json();
  assert.equal(mountAllResponse.status, 200);
  assert.equal(mountAll.ok, true);
  assert.ok(mountAll.sessions >= 3);
  for (const base of [createdSession, bulkSession, 'public']) {
    assert.equal(
      readFileSync(join(workspaceRoot, base, 'skills', bulkMountedSkill, 'references', 'guide.md'), 'utf8'),
      'bulk guide\n',
      `mount_all must mount the read-only Skill copy into ${base}`,
    );
  }
  const bulkWrite = await fetch(`http://127.0.0.1:${port}/file_write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: bulkSession, path: `skills/${bulkMountedSkill}/SKILL.md`, content: 'changed' }),
  });
  assert.equal(bulkWrite.status, 400, 'mount_all copies must stay read-only');
  const unmountAllResponse = await fetch(`http://127.0.0.1:${port}/skill_unmount_all`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ installPath: bulkMountedSkill }),
  });
  const unmountAll = await unmountAllResponse.json();
  assert.equal(unmountAllResponse.status, 200);
  assert.equal(unmountAll.ok, true);
  assert.ok(unmountAll.removed >= 3);
  for (const base of [createdSession, bulkSession, 'public']) {
    assert.equal(existsSync(join(workspaceRoot, base, 'skills', bulkMountedSkill)), false, `unmount_all must remove the copy from ${base}`);
  }
  assert.equal((await fetch(`http://127.0.0.1:${port}/skill_mount_all`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ installPath: '../escape' }),
  })).status, 400);
  assert.equal((await fetch(`http://127.0.0.1:${port}/skill_unmount_all`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ installPath: '../escape' }),
  })).status, 400);

  rmSync(join(workspaceRoot, otherSession), { recursive: true, force: true });
  const missingDirectoryListResponse = await fetch(`http://127.0.0.1:${port}/file_list`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession }),
  });
  const missingDirectoryList = await missingDirectoryListResponse.json();
  assert.equal(missingDirectoryListResponse.status, 200);
  assert.deepEqual(missingDirectoryList.files, []);
  assert.equal(existsSync(join(workspaceRoot, otherSession)), false, 'listing must not create a missing session directory');

  const createOnWriteResponse = await fetch(`http://127.0.0.1:${port}/file_write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession, path: 'created.txt', content: 'created on write' }),
  });
  const createOnWrite = await createOnWriteResponse.json();
  assert.equal(createOnWriteResponse.status, 200);
  assert.equal(createOnWrite.ok, true);
  assert.equal(readFileSync(join(workspaceRoot, otherSession, 'created.txt'), 'utf8'), 'created on write');

  // file_read 元信息探测：file_read 工具据此决定文本 / 图片分支。
  writeFileSync(
    join(workspaceRoot, otherSession, 'probe.png'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  const probePngResponse = await fetch(`http://127.0.0.1:${port}/file_read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession, path: 'probe.png', meta: true }),
  });
  const probePng = await probePngResponse.json();
  assert.equal(probePngResponse.status, 200);
  assert.equal(probePng.kind, 'image');
  assert.equal(probePng.mime, 'image/png');
  assert.equal(probePng.size, 8);
  assert.equal(probePng.content, undefined);
  const probeTextResponse = await fetch(`http://127.0.0.1:${port}/file_read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession, path: 'created.txt', meta: true }),
  });
  const probeText = await probeTextResponse.json();
  assert.equal(probeTextResponse.status, 200);
  assert.equal(probeText.kind, 'text');
  assert.equal(probeText.mime, 'text/plain');

  const publicLink = join(workspaceRoot, otherSession, 'public');
  assert.equal(existsSync(publicLink), false, 'session creation must not add a public symlink');

  writeFileSync(join(workspaceRoot, 'public', publicFile), 'shared content');
  const publicReadResponse = await fetch(`http://127.0.0.1:${port}/file_read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession, path: `public/${publicFile}` }),
  });
  const publicRead = await publicReadResponse.json();
  assert.notEqual(publicRead.content, 'shared content', 'ordinary sessions must not read the public workspace');

  const publicWriteResponse = await fetch(`http://127.0.0.1:${port}/file_write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession, path: `public/${publicFile}`, content: 'session-local content' }),
  });
  assert.equal(publicWriteResponse.status, 200);
  assert.equal(readFileSync(join(workspaceRoot, otherSession, 'public', publicFile), 'utf8'), 'session-local content');
  assert.equal(readFileSync(join(workspaceRoot, 'public', publicFile), 'utf8'), 'shared content');

  const publicListResponse = await fetch(`http://127.0.0.1:${port}/file_list`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession }),
  });
  const publicList = await publicListResponse.json();
  assert.equal(publicListResponse.status, 200);
  assert.equal(lstatSync(publicLink).isSymbolicLink(), false, 'a session-local public directory must not become a shared link');

  const publicDeleteResponse = await fetch(`http://127.0.0.1:${port}/session_delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: 'public' }),
  });
  const publicDelete = await publicDeleteResponse.json();
  assert.equal(publicDeleteResponse.status, 400);
  assert.match(publicDelete.message, /The public workspace cannot be deleted/);
  assert.equal(existsSync(join(workspaceRoot, 'public')), true, 'the public workspace must survive a session deletion request');

  writeFileSync(join(workspaceRoot, otherSession, 'preview.bin'), Buffer.from([0, 1, 2, 255]));
  const preview = await previewRead({ session: otherSession, path: 'preview.bin' });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.ok, true);
  assert.deepEqual(Buffer.from(preview.body.content, 'base64'), Buffer.from([0, 1, 2, 255]));
  const previewTraversal = await previewRead({ session: otherSession, path: '../public/preview.bin' });
  assert.equal(previewTraversal.status, 400);
  assert.match(previewTraversal.body.message, /Path must not contain \.\./);
  writeFileSync(join(workspaceRoot, 'public', 'preview.html'), '<!doctype html><title>Public preview</title>');
  const publicPreview = await previewRead({ session: otherSession, path: 'public/preview.html' });
  assert.equal(publicPreview.status, 400);

  const externalDir = mkdtempSync(join(tmpdir(), 'command-service-external-'));
  writeFileSync(join(externalDir, 'secret.txt'), 'outside');
  // Windows 用 junction（无需管理员/开发者模式，目标须为绝对路径）；Unix 用目录符号链接
  symlinkSync(externalDir, join(workspaceRoot, otherSession, 'external'), IS_WIN ? 'junction' : 'dir');
  const externalReadResponse = await fetch(`http://127.0.0.1:${port}/file_read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession, path: 'external/secret.txt' }),
  });
  const externalRead = await externalReadResponse.json();
  assert.equal(externalReadResponse.status, 400);
  assert.equal(externalRead.ok, false);
  assert.match(externalRead.message, /Path is outside the workspace/);
  const absoluteReadResponse = await fetch(`http://127.0.0.1:${port}/file_read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession, path: forward(join(externalDir, 'secret.txt')) }),
  });
  const absoluteRead = await absoluteReadResponse.json();
  assert.equal(absoluteReadResponse.status, 400);
  assert.equal(absoluteRead.ok, false);
  assert.match(absoluteRead.message, /Invalid path/);
  const traversalReadResponse = await fetch(`http://127.0.0.1:${port}/file_read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession, path: `../public/${publicFile}` }),
  });
  const traversalRead = await traversalReadResponse.json();
  assert.equal(traversalReadResponse.status, 400);
  assert.equal(traversalRead.ok, false);
  assert.match(traversalRead.message, /Path must not contain \.\./);
  const externalWriteResponse = await fetch(`http://127.0.0.1:${port}/file_write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
    body: JSON.stringify({ session: otherSession, path: 'external/new/nested.txt', content: 'outside write' }),
  });
  const externalWrite = await externalWriteResponse.json();
  assert.equal(externalWriteResponse.status, 400);
  assert.equal(externalWrite.ok, false);
  assert.match(externalWrite.message, /Path is outside the workspace/);
  assert.equal(existsSync(join(externalDir, 'new')), false, 'unapproved writes must not create directories outside the workspace');
  rmSync(externalDir, { recursive: true, force: true });

  const allowlisted = await post({ script: 'true', session });
  assert.equal(allowlisted.ok, true, `allowlisted commands must execute directly: ${JSON.stringify(allowlisted)}`);
  assert.equal(allowlisted.output, '');

  // shell 内建 `command`：Android 的 PATH 里没有 command 可执行文件，不能直接 spawn。
  const commandProbe = await post({ script: 'command -v sh', session });
  assert.equal(commandProbe.ok, true, `command -v must work without a command binary: ${JSON.stringify(commandProbe)}`);
  assert.equal(commandProbe.needConfirm, undefined, 'command -v is a read-only query and must not require confirmation');
  assert.ok(commandProbe.output.trim().length > 0);

  const commandMissing = await post({ script: 'command -v command-that-does-not-exist', session });
  assert.equal(commandMissing.ok, false);
  assert.equal(commandMissing.needConfirm, undefined, 'a missing query target must not fall through to confirmation');

  const commandVerbose = await post({ script: 'command -V sh', session });
  assert.equal(commandVerbose.ok, true);
  assert.match(commandVerbose.output, /sh/);

  const commandPipeline = await post({ script: 'command -v sh | wc -l', session });
  assert.equal(commandPipeline.ok, true, 'command -v must work in pipelines');
  assert.equal(commandPipeline.output.trim(), '1');

  const commandRedirect = await post({ script: `command -v sh > ${IS_WIN ? 'NUL' : '/dev/null'} && echo found`, session });
  assert.equal(commandRedirect.ok, true);
  assert.equal(commandRedirect.output, 'found');

  const commandWrapped = await post({ script: 'command echo wrapped', session });
  assert.equal(commandWrapped.ok, true);
  assert.equal(commandWrapped.output, 'wrapped');

  const commandNoop = await post({ script: 'command', session });
  assert.equal(commandNoop.ok, true, 'command without a command name succeeds silently');

  const commandWrappedNonAllowlisted = await post({ script: 'command -- node --version', session });
  assert.equal(commandWrappedNonAllowlisted.needConfirm, true, 'command -- must not bypass the allowlist gate');

  const commandQueryEscape = await post({ script: `command -v ${forward(join(root, '.gitignore'))}`, session });
  assert.equal(commandQueryEscape.ok, false, 'command -v must still enforce the workspace path boundary');
  assert.match(commandQueryEscape.message, /Script paths must stay within the current session workspace/);

  const internalAbsoluteFile = join(workspaceRoot, session, 'internal-absolute.txt');
  const internalAbsolute = await post({ script: `touch ${forward(internalAbsoluteFile)}`, session });
  assert.equal(internalAbsolute.ok, true, `an absolute path inside the session must not require confirmation: ${JSON.stringify(internalAbsolute)}`);
  assert.equal(existsSync(internalAbsoluteFile), true);

  const traversalPath = `../outside-${process.pid}.txt`;
  const traversalRequest = await post({ script: `touch ${traversalPath}`, session });
  assert.equal(traversalRequest.ok, false, 'parent traversal outside the session must be rejected');
  assert.match(traversalRequest.message, /Script write paths must stay within the current session workspace/);
  assert.equal(existsSync(join(workspaceRoot, `outside-${process.pid}.txt`)), false);

  const externalShellFile = join(fakeBin, 'external-shell-write.txt');
  const externalPathRequest = await post({ script: `touch ${forward(externalShellFile)}`, session });
  assert.equal(externalPathRequest.ok, false, 'an absolute path outside the session must be rejected');
  assert.match(externalPathRequest.message, /Script write paths must stay within the current session workspace/);
  assert.equal(existsSync(externalShellFile), false, 'external writes must not run before approval');
  const externalCopyRequest = await post({
    script: `cp ${forward(join(root, '.gitignore'))} copied-from-external.txt`,
    session,
  });
  assert.equal(externalCopyRequest.ok, false, 'copying from an external source into the session must be rejected');
  assert.match(externalCopyRequest.message, /Script read paths must stay within the current session workspace/);
  assert.equal(existsSync(join(workspaceRoot, session, 'copied-from-external.txt')), false);
  const publicPathRequest = await post({ script: `cat public/${publicFile}`, session });
  assert.equal(publicPathRequest.ok, false, 'ordinary sessions must not read the public workspace');

  const absoluteExternalRead = await post({ script: `cat ${forward(join(root, '.gitignore'))}`, session });
  assert.equal(absoluteExternalRead.ok, false, 'reading an absolute external path must be rejected');
  assert.match(absoluteExternalRead.message, /Script read paths must stay within the current session workspace/);

  const copyToSessionPublicPath = await post({ script: `cp created.txt public/${missingPublicTarget}`, session: otherSession });
  assert.equal(copyToSessionPublicPath.ok, true, 'public is an ordinary session-local directory');
  assert.equal(existsSync(join(workspaceRoot, otherSession, 'public', missingPublicTarget)), true);
  assert.equal(existsSync(join(workspaceRoot, 'public', missingPublicTarget)), false, 'the shared public workspace must remain unchanged');

  // 非白名单改动型命令（mv / rm 等）同样先做路径分类：越界直接拒绝，不得进入确认通道
  const mvToSessionPublic = await post({ script: `mv created.txt public/moved-${missingPublicTarget}`, session: otherSession });
  assert.equal(mvToSessionPublic.ok, false, 'non-allowlisted mv still requires confirmation');
  assert.equal(mvToSessionPublic.needConfirm, true);
  assert.equal(existsSync(join(workspaceRoot, otherSession, 'created.txt')), true, 'the source file must survive without confirmation');
  assert.equal(existsSync(join(workspaceRoot, 'public', `moved-${missingPublicTarget}`)), false, 'the shared workspace must remain unchanged');

  const mvFromSessionPublic = await post({ script: `mv public/${publicFile} moved-from-public.txt`, session: otherSession });
  assert.equal(mvFromSessionPublic.ok, false);
  assert.equal(mvFromSessionPublic.needConfirm, true);

  const rmExternal = await post({ script: `rm ${forward(join(root, '.gitignore'))}`, session: otherSession });
  assert.equal(rmExternal.ok, false, 'removing an external file must be rejected');
  assert.equal(rmExternal.needConfirm, undefined, 'an out-of-session removal must not offer confirmation');
  assert.match(rmExternal.message, /Script write paths must stay within the current session workspace/);
  assert.equal(existsSync(join(root, '.gitignore')), true, 'the external file must survive a rejected rm');

  const mvInsideSession = await post({ script: 'mv created.txt renamed.txt', session: otherSession });
  assert.equal(mvInsideSession.needConfirm, true, 'an in-session mv is still a non-allowlisted command requiring confirmation');
  assert.equal(typeof mvInsideSession.confirmationRequestId, 'string');

  const genericDanglingLink = await post({ script: 'touch external/new-through-dangling-link.txt', session: otherSession });
  assert.equal(genericDanglingLink.ok, false, 'any symlink whose declared target is outside the session must be rejected even when its target is missing');
  assert.match(genericDanglingLink.message, /Script write paths must stay within the current session workspace/);

  symlinkSync(IS_WIN ? join(workspaceRoot, otherSession, 'external') : 'external', join(workspaceRoot, otherSession, 'alias'), IS_WIN ? 'junction' : 'dir');
  const chainedExternalLink = await post({ script: 'cat alias/secret.txt', session: otherSession });
  assert.equal(chainedExternalLink.ok, false, 'external reads through chained symlinks must be rejected');
  assert.match(chainedExternalLink.message, /Script read paths must stay within the current session workspace/);

  const optionEmbeddedPath = await post({
    script: `cp created.txt --target-directory=${forward(fakeBin)}`,
    session: otherSession,
  });
  assert.equal(optionEmbeddedPath.ok, false, 'external write targets embedded in option arguments must be rejected');
  assert.match(optionEmbeddedPath.message, /Script write paths must stay within the current session workspace/);

  const uniqExternalOutput = await post({
    script: `uniq -f 1 created.txt ${forward(join(fakeBin, 'uniq-output.txt'))}`,
    session: otherSession,
  });
  assert.equal(uniqExternalOutput.ok, false, 'optional external output files must be rejected');
  assert.match(uniqExternalOutput.message, /Script write paths must stay within the current session workspace/);

  const compactTargetDirectory = await post({
    script: `cp -t${forward(fakeBin)} created.txt`,
    session: otherSession,
  });
  assert.equal(compactTargetDirectory.ok, false, 'compact target-directory options must not bypass path restrictions');
  assert.match(compactTargetDirectory.message, /Script write paths must stay within the current session workspace/);

  const pipeline = await post({ script: 'printf "alpha\\nbeta\\n" | grep beta', session });
  assert.equal(pipeline.ok, true, 'allowlisted pipeline must execute without confirmation');
  assert.equal(pipeline.output, 'beta');

  const redirected = await post({ script: 'printf "first\\n" > output.txt; printf "second\\n" >> output.txt; cat < output.txt', session });
  assert.equal(redirected.ok, true, 'workspace-contained redirections must execute');
  assert.equal(redirected.output, 'first\nsecond');
  assert.equal(readFileSync(join(workspaceRoot, session, 'output.txt'), 'utf8'), 'first\nsecond\n');

  const intermediateNullDevice = await post({ script: `ls missing-file 2> ${IS_WIN ? 'NUL' : '/dev/null'} | wc -l`, session });
  assert.equal(intermediateNullDevice.ok, true, 'stderr may be discarded on a non-last pipeline command');
  assert.equal(intermediateNullDevice.output.trim(), '0');

  const intermediateStderrFile = `intermediate-stderr-${process.pid}.txt`;
  const intermediateStderr = await post({ script: `ls missing-file 2> ${intermediateStderrFile} | wc -l`, session });
  assert.equal(intermediateStderr.ok, true, 'stderr may be redirected to a file on a non-last pipeline command');
  assert.equal(intermediateStderr.output.trim(), '0');
  assert.notEqual(
    readFileSync(join(workspaceRoot, session, intermediateStderrFile), 'utf8'),
    '',
    'the intermediate command standard error must be written to its own file',
  );

  const externalIntermediateStderr = await post({
    script: `ls missing-file 2> ${forward(join(fakeBin, 'intermediate-stderr.txt'))} | wc -l`,
    session,
  });
  assert.equal(externalIntermediateStderr.ok, false, 'an intermediate stderr redirect outside the session must be rejected');
  assert.match(externalIntermediateStderr.message, /Script write paths must stay within the current session workspace/);

  const shapeMarker = `shape-marker-${process.pid}.txt`;
  const invalidOutputShape = await post({ script: `touch ${shapeMarker}; printf "out\\n" > shape-out.txt | cat`, session });
  assert.equal(invalidOutputShape.ok, false, 'output redirection on a non-last pipeline command must be rejected');
  assert.match(invalidOutputShape.message, /Output redirection is only supported for the last pipeline command/);
  assert.equal(existsSync(join(workspaceRoot, session, shapeMarker)), false, 'pipeline shape errors must be rejected before any command runs');

  const invalidInputShape = await post({ script: 'printf "out\\n" | cat < output.txt', session });
  assert.equal(invalidInputShape.ok, false, 'input redirection on a non-first pipeline command must be rejected');
  assert.match(invalidInputShape.message, /Input redirection is only supported for the first pipeline command/);

  const nullDevice = IS_WIN ? 'NUL' : '/dev/null';
  const nullDeviceRedirect = await post({ script: `ls missing-file 2> ${nullDevice}`, session });
  assert.equal(nullDeviceRedirect.ok, false, 'the command exit status is preserved when standard error is discarded');
  assert.doesNotMatch(nullDeviceRedirect.message, /Script write paths must stay within the current session workspace/);

  const nullDeviceOutput = await post({ script: `printf discarded > ${nullDevice}`, session });
  assert.equal(nullDeviceOutput.ok, true, 'the platform null device may be used as an output redirect sink');
  assert.equal(nullDeviceOutput.output, '');

  const nullDeviceCommandTarget = await post({ script: `touch ${nullDevice}`, session });
  assert.equal(nullDeviceCommandTarget.ok, false, 'the platform null device must not be accepted as a command file target');
  assert.match(nullDeviceCommandTarget.message, /Script write paths must stay within the current session workspace/);

  const multilineQuoted = await post({
    script: 'echo "line1 apple\nline2 banana\nline3 apple\nline4 cherry" > multiline.txt\ncat multiline.txt | grep -c "apple"',
    session,
  });
  assert.equal(multilineQuoted.ok, true, 'newlines inside quoted arguments must remain literal content');
  assert.equal(multilineQuoted.output, '2');
  assert.equal(readFileSync(join(workspaceRoot, session, 'multiline.txt'), 'utf8'), 'line1 apple\nline2 banana\nline3 apple\nline4 cherry\n');

  const stderrRedirectRequest = await post({
    script: 'sh -c "echo stdout-part; echo stderr-part 1>&2" > out.txt 2> err.txt',
    session,
  });
  assert.equal(stderrRedirectRequest.needConfirm, true, 'shell launchers must still require confirmation');
  assert.equal((await approve(stderrRedirectRequest.confirmationRequestId)).body.ok, true);
  const stderrRedirect = await post({
    script: 'sh -c "echo stdout-part; echo stderr-part 1>&2" > out.txt 2> err.txt',
    session,
    confirmationRequestId: stderrRedirectRequest.confirmationRequestId,
  });
  assert.equal(stderrRedirect.ok, true, 'stdout and stderr must support distinct workspace files');
  assert.equal(readFileSync(join(workspaceRoot, session, 'out.txt'), 'utf8'), 'stdout-part\n');
  assert.equal(readFileSync(join(workspaceRoot, session, 'err.txt'), 'utf8'), 'stderr-part\n');

  const mergedStandardErrorRequest = await post({ script: 'sh -c "echo stderr-part 1>&2" 2>&1 | grep stderr', session });
  assert.equal(mergedStandardErrorRequest.needConfirm, true);
  assert.equal((await approve(mergedStandardErrorRequest.confirmationRequestId)).body.ok, true);
  const mergedStandardError = await post({
    script: 'sh -c "echo stderr-part 1>&2" 2>&1 | grep stderr',
    session,
    confirmationRequestId: mergedStandardErrorRequest.confirmationRequestId,
  });
  assert.equal(mergedStandardError.ok, true, '2>&1 must merge into a following pipeline');
  assert.equal(mergedStandardError.output, 'stderr-part');

  const sessionPublicRedirect = await post({ script: `echo session-local > public/${publicFile}`, session: otherSession });
  assert.equal(sessionPublicRedirect.ok, true, 'redirection may write to a session-local public directory');
  assert.equal(readFileSync(join(workspaceRoot, otherSession, 'public', publicFile), 'utf8'), 'session-local\n');
  assert.equal(readFileSync(join(workspaceRoot, 'public', publicFile), 'utf8'), 'shared content');

  const externalRedirect = await post({ script: `cat < ${forward(join(root, '.gitignore'))}`, session });
  assert.equal(externalRedirect.ok, false, 'redirection must not read external files');
  assert.match(externalRedirect.message, /Script read paths must stay within the current session workspace/);

  const confirmedPipeline = await post({ script: 'echo safe | env', session });
  assert.equal(confirmedPipeline.needConfirm, true, 'each pipeline command must be allowlist checked');

  const environmentRequest = await post({ script: 'env', session });
  assert.equal(environmentRequest.needConfirm, true, 'environment inspection must require confirmation');
  const environmentApproval = await approve(environmentRequest.confirmationRequestId);
  assert.equal(environmentApproval.body.ok, true);
  const environmentResult = await post({
    script: 'env',
    session,
    confirmationRequestId: environmentRequest.confirmationRequestId,
  });
  assert.equal(environmentResult.ok, true);
  const childEnvironment = Object.fromEntries(
    environmentResult.output.split('\n').map((line) => {
      const separator = line.indexOf('=');
      return separator === -1 ? [line, ''] : [line.slice(0, separator), line.slice(separator + 1)];
    }),
  );
  // 服务端只向子进程传入显式环境白名单。Windows 上 MSYS 工具（env.exe）会额外附加
  // Windows 系统环境块中的固定项（HOMEDRIVE/TEMP/SYSTEMROOT 等），因此断言为：
  // 白名单变量必须存在 + 敏感变量一律不得出现（而非精确等于 5 个）。
  for (const key of ['HOME', 'LANG', 'LC_ALL', 'PATH', 'TMPDIR']) {
    assert.ok(key in childEnvironment, `child environment must include ${key}`);
  }
  assert.deepEqual(
    Object.keys(childEnvironment).filter((key) => ![
      'HOME', 'LANG', 'LC_ALL', 'PATH', 'TMPDIR',
      'HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'SYSTEMDRIVE', 'SYSTEMROOT',
      'TEMP', 'TERM', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR',
    ].includes(key)).sort(),
    [],
    'child commands must not inherit any other environment variables',
  );
  // HOME 固定隔离；TMPDIR 则是本次执行在会话工作区内的临时目录。
  assert.match(childEnvironment.HOME, /tavern-harness-env-[^/]+\/home$/);
  assert.match(childEnvironment.TMPDIR.replace(/\\/g, '/'), new RegExp(`${forward(join(workspaceRoot, session, '.tmp'))}/[a-f0-9]{32}$`));
  assert.notEqual(childEnvironment.HOME, process.env.HOME);
  assert.equal(environmentResult.output.includes(hostSecret), false);
  assert.equal(environmentResult.output.includes(serviceToken), false);
  assert.equal(environmentResult.output.includes(approvalToken), false);
  assert.equal(environmentResult.output.includes('SSH_AUTH_SOCK='), false);
  assert.equal(environmentResult.output.includes('GIT_ASKPASS='), false);

  const scriptAtCharacterLimit = `echo ${'x'.repeat(7995)}`;
  assert.equal(scriptAtCharacterLimit.length, 8000);
  const atCharacterLimit = await post({ script: scriptAtCharacterLimit, session });
  assert.equal(atCharacterLimit.ok, true, 'an 8000-character script must be accepted');

  const overCharacterLimit = await post({ script: `${scriptAtCharacterLimit}x`, session });
  assert.equal(overCharacterLimit.ok, false);
  assert.equal(overCharacterLimit.message, 'Script exceeds 8,000 characters');

  const scriptAtCommandLimit = Array.from({ length: 20 }, () => 'true').join(';');
  const atCommandLimit = await post({ script: scriptAtCommandLimit, session });
  assert.equal(atCommandLimit.ok, true, '20 parsed commands must be accepted');

  const overCommandLimit = await post({ script: `${scriptAtCommandLimit};true`, session });
  assert.equal(overCommandLimit.ok, false);
  assert.equal(overCommandLimit.message, 'Script contains more than 20 commands');

  for (const command of ['jq', 'bc']) {
    const result = await post({ script: `${command} --version`, session });
    assert.equal(result.needConfirm, undefined, `${command} must execute without confirmation`);
  }

  const confirmationRequiredCommands = [
    'node', 'npm', 'npx', 'git',
    'env', 'xargs', 'awk', 'find', 'sed', 'tar', 'zip', 'sort', 'openssl',
    'calc', 'type', 'gzip', 'gunzip', 'xz', 'unzip',
  ];
  for (const command of confirmationRequiredCommands) {
    const result = await post({ script: `${command} --version`, session });
    assert.equal(result.needConfirm, true, `${command} must require confirmation`);
    assert.equal(typeof result.confirmationRequestId, 'string');
  }

  const nonAllowlistedScript = 'command-that-does-not-exist';
  const nonAllowlisted = await post({ script: nonAllowlistedScript, session });
  assert.equal(nonAllowlisted.needConfirm, true, 'every non-allowlisted command must require confirmation');
  assert.equal(nonAllowlisted.confirmationReason, 'non_allowlisted');
  assert.equal(typeof nonAllowlisted.confirmationRequestId, 'string');

  const nonAllowlistedExternalPath = await post({ script: `node ${forward(externalShellFile)}`, session });
  assert.equal(nonAllowlistedExternalPath.ok, false);
  assert.equal(nonAllowlistedExternalPath.needConfirm, undefined, 'an explicit external path must be rejected before non-allowlisted confirmation');
  assert.match(nonAllowlistedExternalPath.message, /Script paths must stay within the current session workspace/);

  const externalPythonScript = await post({ script: `python3 ${forward(join(root, 'hello.py'))}`, session });
  assert.equal(externalPythonScript.ok, false, 'executing a Python script outside the session must be rejected');
  assert.equal(externalPythonScript.needConfirm, undefined, 'an external script path must not offer confirmation');
  assert.match(externalPythonScript.message, /Script paths must stay within the current session workspace/);

  const unapprovedNonAllowlisted = await post({
    script: nonAllowlistedScript,
    session,
    confirmationRequestId: nonAllowlisted.confirmationRequestId,
  });
  assert.equal(unapprovedNonAllowlisted.needConfirm, true, 'an unapproved request ID must not execute');

  const unauthorizedApproval = await approve(nonAllowlisted.confirmationRequestId, 'wrong-approval-token');
  assert.equal(unauthorizedApproval.status, 401, 'approval requires the separate approval token');

  const approval = await approve(nonAllowlisted.confirmationRequestId);
  assert.equal(approval.status, 200);
  assert.equal(approval.body.ok, true);
  const permittedNonAllowlisted = await post({
    script: nonAllowlistedScript,
    session,
    confirmationRequestId: nonAllowlisted.confirmationRequestId,
  });
  assert.equal(permittedNonAllowlisted.ok, false);
  assert.match(permittedNonAllowlisted.message, /Failed to execute command-that-does-not-exist/);
  assert.equal(permittedNonAllowlisted.needConfirm, undefined, 'an approved command must reach execution');

  const script = 'rm marker.txt';
  const forged = await post({ script, session, confirmed: true });
  assert.equal(forged.needConfirm, true, 'confirmed:true must not bypass confirmation');
  assert.equal(typeof forged.confirmationRequestId, 'string');

  const directRetry = await post({ script, session, confirmationRequestId: forged.confirmationRequestId });
  assert.equal(directRetry.needConfirm, true, 'a request ID alone must not prove user approval');

  const approvedRequest = await approve(forged.confirmationRequestId);
  assert.equal(approvedRequest.body.ok, true);
  const approved = await post({ script, session, confirmationRequestId: forged.confirmationRequestId });
  assert.equal(approved.ok, false);
  assert.match(approved.message, /marker\.txt/);
  assert.equal(approved.needConfirm, undefined, 'an approved request must reach command execution');

  const replayed = await post({ script, session, confirmationRequestId: forged.confirmationRequestId });
  assert.equal(replayed.needConfirm, true, 'an approved request must be single-use');

  const grandchildCode = `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(timeoutMarker)}, 'alive'), 7000)`;
  const parentCode = `const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', ${JSON.stringify(grandchildCode)}], { stdio: 'ignore' }); setTimeout(() => {}, 20000)`;
  const timeoutScript = `node -e ${JSON.stringify(parentCode)}`;
  const timeoutConfirmation = await post({ script: timeoutScript, session });
  assert.equal(timeoutConfirmation.needConfirm, true);
  const timeoutApproval = await approve(timeoutConfirmation.confirmationRequestId);
  assert.equal(timeoutApproval.body.ok, true);
  const timedOut = await post({
    script: timeoutScript,
    session,
    confirmationRequestId: timeoutConfirmation.confirmationRequestId,
  });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.message, /Command timed out \(5000ms\)/);
  await delay(3000);
  assert.equal(
    existsSync(join(workspaceRoot, session, timeoutMarker)),
    false,
    'timing out a command must terminate its descendant processes',
  );

  const changedScriptApproval = await approve(replayed.confirmationRequestId);
  assert.equal(changedScriptApproval.body.ok, true);
  const changedScript = await post({ script: 'rm other.txt', session, confirmationRequestId: replayed.confirmationRequestId });
  assert.equal(changedScript.needConfirm, true, 'an approval must be bound to the script');

  const changedSessionApproval = await approve(changedScript.confirmationRequestId);
  assert.equal(changedSessionApproval.body.ok, true);
  const changedSession = await post({ script, session: otherSession, confirmationRequestId: changedScript.confirmationRequestId });
  assert.equal(changedSession.needConfirm, true, 'an approval must be bound to the session');
} finally {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/session_delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Command-Service-Token': serviceToken },
      body: JSON.stringify({ session: createdSession }),
    });
    await response.text();
  } catch { /* server may already be stopped */ }
  server.kill('SIGKILL');
  rmSync(fakeBin, { recursive: true, force: true });
  rmSync(runtimeRoot, { recursive: true, force: true });
  rmSync(workspaceRoot, { recursive: true, force: true });
  rmSync(dataRoot, { recursive: true, force: true });
  rmSync(standardProjectRoot, { recursive: true, force: true });
}

console.log('local command policy tests passed');
