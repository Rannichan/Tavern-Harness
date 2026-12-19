import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { assertQualifiedName, ensureSkillsRoot, managedSkillPath } from './paths.mjs';
import { inspectSkillPackage, inspectSingleSkillMarkdown, SkillServiceError } from './validator.mjs';
import { fetchGitHubSkillMarkdown } from './source.mjs';

const INSPECTION_TTL_MS = 10 * 60 * 1000;
const inspections = new Map();

function publicInspection(entry) {
  const { skillMarkdown: _skillMarkdown, packageFiles: _packageFiles, contributedToolDefinitions: _definitions, ...inspection } = entry.inspection;
  return { inspectionId: entry.id, expiresAt: entry.expiresAt, ...inspection };
}

function cleanupInspections(now = Date.now()) {
  for (const [id, inspection] of inspections) if (inspection.expiresAt <= now) inspections.delete(id);
}

export async function inspectSkillSource(source) {
  cleanupInspections();
  if (!source || typeof source !== 'object') throw new SkillServiceError('INVALID_SOURCE', 'A structured Skill source is required');
  let content;
  let sourceUri = null;
  let sourceRevision = null;
  let sourceType = 'local';
  if (source.type === 'markdown' && typeof source.content === 'string') {
    content = source.content;
  } else if (source.type === 'package' && Array.isArray(source.files)) {
    const parsedInspection = inspectSkillPackage(source.files);
    const inspection = { ...parsedInspection, sourceUri, sourceRevision, sourceType };
    const entry = {
      id: randomBytes(24).toString('base64url'),
      expiresAt: Date.now() + INSPECTION_TTL_MS,
      inspection,
    };
    inspections.set(entry.id, entry);
    return publicInspection(entry);
  } else if (source.type === 'github' && typeof source.source === 'string') {
    const fetched = await fetchGitHubSkillMarkdown(source.source);
    const parsedInspection = inspectGitHubPackage(fetched);
    const qualifiedName = `${new URL(fetched.sourceUri).hostname}/${new URL(fetched.sourceUri).pathname.split('/').filter(Boolean).slice(0, 2).join('/')}/${parsedInspection.metadata.name}`;
    return storeInspection({
      ...parsedInspection,
      qualifiedName,
      sourceUri: fetched.sourceUri,
      sourceRevision: fetched.sourceRevision,
      sourceType: 'git',
    });
  } else {
    throw new SkillServiceError('INVALID_SOURCE', 'Use a Skill package, markdown, or GitHub Skill source');
  }
  const parsedInspection = inspectSingleSkillMarkdown(content);
  const qualifiedName = sourceType === 'git'
    ? `${new URL(sourceUri).hostname}/${new URL(sourceUri).pathname.split('/').filter(Boolean).slice(0, 2).join('/')}/${parsedInspection.metadata.name}`
    : parsedInspection.qualifiedName;
  const inspection = { ...parsedInspection, qualifiedName, sourceUri, sourceRevision, sourceType };
  return storeInspection(inspection);
}

function storeInspection(inspection) {
  const entry = {
    id: randomBytes(24).toString('base64url'),
    expiresAt: Date.now() + INSPECTION_TTL_MS,
    inspection,
  };
  inspections.set(entry.id, entry);
  return publicInspection(entry);
}

function inspectGitHubPackage(fetched) {
  return inspectSkillPackage(fetched.files);
}

function permissionDiff(previousJson, next) {
  let previous = [];
  try { previous = JSON.parse(previousJson); } catch { /* invalid legacy metadata has no grants */ }
  const before = new Set(Array.isArray(previous) ? previous.filter((value) => typeof value === 'string') : []);
  const after = new Set(next);
  return {
    added: [...after].filter((value) => !before.has(value)).sort(),
    removed: [...before].filter((value) => !after.has(value)).sort(),
  };
}

export async function inspectSkillUpdate(record) {
  cleanupInspections();
  if (record?.sourceType !== 'git' || typeof record.sourceUri !== 'string') {
    throw new SkillServiceError('SKILL_NOT_UPDATABLE', 'Only GitHub-installed Skills can be updated', 409);
  }
  const fetched = await fetchGitHubSkillMarkdown(record.sourceUri);
  const parsed = inspectGitHubPackage(fetched);
  if (parsed.metadata.name !== record.name) throw new SkillServiceError('SKILL_IDENTITY_CHANGED', 'Updated Skill name does not match the installed Skill', 409);
  const inspection = {
    ...parsed,
    qualifiedName: record.qualifiedName,
    sourceUri: fetched.sourceUri,
    sourceRevision: fetched.sourceRevision,
    sourceType: 'git',
    updateFor: record.qualifiedName,
  };
  const publicResult = storeInspection(inspection);
  return {
    ...publicResult,
    updateAvailable: record.integrityHash !== inspection.integrityHash || record.sourceRevision !== inspection.sourceRevision,
    previousVersion: record.version,
    previousRevision: record.sourceRevision,
    previousIntegrityHash: record.integrityHash,
    permissionDiff: permissionDiff(record.permissionsJson, inspection.permissions),
  };
}

export function consumeInspection(inspectionId, expectedHash) {
  cleanupInspections();
  const entry = inspections.get(inspectionId);
  if (!entry) throw new SkillServiceError('INSPECTION_EXPIRED', 'Skill inspection is missing or expired', 410);
  if (typeof expectedHash !== 'string' || expectedHash !== entry.inspection.integrityHash) {
    throw new SkillServiceError('INSPECTION_HASH_MISMATCH', 'Skill inspection content hash does not match', 409);
  }
  inspections.delete(inspectionId);
  return entry.inspection;
}

async function writeManagedSkill(tempPath, inspection, sourceUri, now) {
  await mkdir(tempPath, { recursive: false });
  const packageFiles = inspection.packageFiles ?? { 'SKILL.md': inspection.skillMarkdown, 'manifest.json': JSON.stringify(inspection.manifest, null, 2) };
  for (const [relativePath, value] of Object.entries(packageFiles)) {
    const path = join(tempPath, relativePath);
    const content = Buffer.isBuffer(value) ? value : typeof value === 'string' ? value : value?.contentBase64 ? Buffer.from(value.contentBase64, 'base64') : value?.content;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { flag: 'wx' });
  }
  await writeFile(join(tempPath, '.tavern-lock.json'), `${JSON.stringify({
    source: sourceUri,
    revision: inspection.sourceRevision ?? null,
    integrity: inspection.integrityHash,
    installedAt: now,
  }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
}

export async function prepareSkillInstall(dataDir, inspection, sourceUri = inspection.sourceUri ?? null) {
  const qualifiedName = assertQualifiedName(inspection.qualifiedName);
  const root = ensureSkillsRoot(dataDir);
  const finalPath = managedSkillPath(dataDir, qualifiedName);
  try {
    await stat(finalPath);
    throw new SkillServiceError('SKILL_ALREADY_INSTALLED', 'A Skill with this qualifiedName is already installed', 409);
  } catch (error) {
    if (error instanceof SkillServiceError) throw error;
    if (error?.code !== 'ENOENT') throw error;
  }
  const tempPath = join(root, `.install-${randomUUID()}`);
  const now = Date.now();
  try {
    await writeManagedSkill(tempPath, inspection, sourceUri, now);
    await rename(tempPath, finalPath);
  } catch (error) {
    await rm(tempPath, { recursive: true, force: true });
    throw error;
  }
  return {
    finalPath,
    record: {
      qualifiedName,
      name: inspection.metadata.name,
      displayName: inspection.metadata.displayName || inspection.metadata.name,
      description: inspection.metadata.description,
      version: inspection.metadata.version,
      sourceType: inspection.sourceType ?? 'local',
      sourceUri,
      sourceRevision: inspection.sourceRevision ?? null,
      installPath: basename(finalPath),
      manifestJson: JSON.stringify(inspection.manifest),
      permissionsJson: JSON.stringify(inspection.permissions),
      integrityHash: inspection.integrityHash,
      instructionChars: inspection.instructionChars,
      estimatedTokens: inspection.estimatedTokens,
      activationMode: 'manual',
      trustState: 'user-approved',
      unavailableReason: null,
      enabled: true,
      installedAt: now,
      updatedAt: now,
    },
    toolBindings: [
      ...inspection.requiredTools.map((toolName) => ({ toolName, source: 'required' })),
      ...(inspection.contributedToolDefinitions ?? []).map((definition) => ({ ...definition, source: 'contributed' })),
    ],
  };
}

export async function prepareSkillUpdate(dataDir, current, inspection) {
  if (inspection.updateFor !== current.qualifiedName || inspection.qualifiedName !== current.qualifiedName) {
    throw new SkillServiceError('UPDATE_INSPECTION_MISMATCH', 'Inspection does not belong to this installed Skill', 409);
  }
  const finalPath = managedSkillPath(dataDir, current.qualifiedName);
  const root = ensureSkillsRoot(dataDir);
  const tempPath = join(root, `.update-${randomUUID()}`);
  const backupPath = join(root, `.backup-${randomUUID()}`);
  const now = Date.now();
  try {
    await writeManagedSkill(tempPath, inspection, current.sourceUri, now);
  } catch (error) {
    await rm(tempPath, { recursive: true, force: true });
    throw error;
  }
  return {
    finalPath,
    tempPath,
    backupPath,
    record: {
      ...current,
      displayName: inspection.metadata.displayName || inspection.metadata.name,
      description: inspection.metadata.description,
      version: inspection.metadata.version,
      sourceUri: inspection.sourceUri,
      sourceRevision: inspection.sourceRevision,
      manifestJson: JSON.stringify(inspection.manifest),
      permissionsJson: JSON.stringify(inspection.permissions),
      integrityHash: inspection.integrityHash,
      instructionChars: inspection.instructionChars,
      estimatedTokens: inspection.estimatedTokens,
      trustState: 'user-approved',
      updatedAt: now,
    },
    toolBindings: [
      ...inspection.requiredTools.map((toolName) => ({ toolName, source: 'required' })),
      ...(inspection.contributedToolDefinitions ?? []).map((definition) => ({ ...definition, source: 'contributed' })),
    ],
  };
}

export async function activatePreparedUpdate(prepared) {
  await rename(prepared.finalPath, prepared.backupPath);
  try {
    await rename(prepared.tempPath, prepared.finalPath);
  } catch (error) {
    await rename(prepared.backupPath, prepared.finalPath);
    throw error;
  }
}

export async function commitPreparedUpdate(prepared) {
  await rm(prepared.backupPath, { recursive: true, force: true });
}

export async function rollbackPreparedUpdate(prepared) {
  await rm(prepared.tempPath, { recursive: true, force: true });
  try {
    await stat(prepared.backupPath);
    await rm(prepared.finalPath, { recursive: true, force: true });
    await rename(prepared.backupPath, prepared.finalPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

export async function rollbackPreparedInstall(finalPath) {
  await rm(finalPath, { recursive: true, force: true });
}

export async function removeInstalledSkill(dataDir, record) {
  assertQualifiedName(record.qualifiedName);
  const expected = managedSkillPath(dataDir, record.qualifiedName);
  if (basename(expected) !== record.installPath || dirname(expected) !== dirname(managedSkillPath(dataDir, record.qualifiedName))) {
    throw new SkillServiceError('INVALID_INSTALL_PATH', 'Skill install path is invalid', 409);
  }
  await rm(expected, { recursive: true, force: true });
}

export async function readInstalledSkillMarkdown(dataDir, record) {
  const path = managedSkillPath(dataDir, record.qualifiedName);
  return readFile(join(path, 'SKILL.md'), 'utf8');
}
