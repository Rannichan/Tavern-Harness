import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const QUALIFIED_NAME_PATTERN = /^(?:local|builtin)\/[a-z0-9]+(?:-[a-z0-9]+)*$|^github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function skillsRoot(dataDir) {
  return resolve(dataDir, 'skills');
}

export function ensureSkillsRoot(dataDir) {
  const root = skillsRoot(dataDir);
  mkdirSync(root, { recursive: true });
  return root;
}

export function assertQualifiedName(value) {
  if (typeof value !== 'string' || value.length > 255 || !QUALIFIED_NAME_PATTERN.test(value)) {
    const error = new Error('Invalid Skill qualifiedName');
    error.status = 400;
    throw error;
  }
  return value;
}

export function managedSkillDirectoryName(qualifiedName) {
  return assertQualifiedName(qualifiedName).replaceAll('/', '.');
}

export function managedSkillPath(dataDir, qualifiedName) {
  return join(skillsRoot(dataDir), managedSkillDirectoryName(qualifiedName));
}
