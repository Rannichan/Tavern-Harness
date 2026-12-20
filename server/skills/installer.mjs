import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { assertQualifiedName, ensureSkillsRoot, managedSkillPath, skillsRoot } from './paths.mjs';
import { resolveStandardSkillDirectory } from './standard.mjs';
import { inspectSkillPackage, inspectSingleSkillMarkdown, SkillServiceError } from './validator.mjs';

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
  let parsedInspection;
  if (source.type === 'markdown' && typeof source.content === 'string') {
    parsedInspection = inspectSingleSkillMarkdown(source.content);
  } else if (source.type === 'package' && Array.isArray(source.files)) {
    parsedInspection = inspectSkillPackage(source.files);
  } else {
    throw new SkillServiceError('INVALID_SOURCE', 'Use a local Skill package or SKILL.md markdown');
  }
  const inspection = { ...parsedInspection, sourceType: 'local' };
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

async function writeManagedSkill(tempPath, inspection, now) {
  await mkdir(tempPath, { recursive: false });
  const packageFiles = inspection.packageFiles ?? { 'SKILL.md': inspection.skillMarkdown, 'manifest.json': JSON.stringify(inspection.manifest, null, 2) };
  for (const [relativePath, value] of Object.entries(packageFiles)) {
    const path = join(tempPath, relativePath);
    const content = Buffer.isBuffer(value) ? value : typeof value === 'string' ? value : value?.contentBase64 ? Buffer.from(value.contentBase64, 'base64') : value?.content;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { flag: 'wx' });
  }
  await writeFile(join(tempPath, '.tavern-lock.json'), `${JSON.stringify({
    integrity: inspection.integrityHash,
    installedAt: now,
  }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
}

export async function prepareSkillInstall(dataDir, inspection) {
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
    await writeManagedSkill(tempPath, inspection, now);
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

export async function rollbackPreparedInstall(finalPath) {
  await rm(finalPath, { recursive: true, force: true });
}

export async function removeInstalledSkill(dataDir, record) {
  if (record.sourceType === 'standard') {
    throw new SkillServiceError('SKILL_MANAGED_EXTERNALLY', 'Standard Skills are managed by the skills CLI; remove them with npx skills remove', 409);
  }
  let expected;
  try {
    expected = managedSkillPath(dataDir, record.qualifiedName);
  } catch (error) {
    const installPath = String(record.installPath ?? '');
    if (record.sourceType !== 'git' || !/^[a-z0-9_.-]+$/i.test(installPath)) throw error;
    expected = join(skillsRoot(dataDir), installPath);
  }
  if (basename(expected) !== record.installPath || dirname(expected) !== skillsRoot(dataDir)) {
    throw new SkillServiceError('INVALID_INSTALL_PATH', 'Skill install path is invalid', 409);
  }
  await rm(expected, { recursive: true, force: true });
}

export async function readInstalledSkillMarkdown(dataDir, record) {
  if (record.sourceType === 'standard') {
    const directory = resolveStandardSkillDirectory(record.installPath);
    if (!directory) throw new SkillServiceError('SKILL_NOT_FOUND', 'Standard Skill directory is unavailable', 404);
    return readFile(join(directory, 'SKILL.md'), 'utf8');
  }
  const path = managedSkillPath(dataDir, record.qualifiedName);
  return readFile(join(path, 'SKILL.md'), 'utf8');
}
