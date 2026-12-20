import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { inspectSkillPackage, parseSkillMarkdown, SkillServiceError } from './validator.mjs';

const MAX_FILES = 1_000;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const IGNORED_DIRECTORIES = new Set(['.git', 'node_modules', '__pycache__', '.pypackages__']);
const IGNORED_ROOT_FILES = new Set(['metadata.json']);
const DIRECTORY_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const TOKEN = /^agents-(project|user)\.([a-z0-9_.-]+)$/i;

function isInside(root, path) {
  return path === root || path.startsWith(root + sep);
}

export function standardSkillsProjectDir() {
  return process.env.TAVERN_HARNESS_PROJECT_DIR
    ? resolve(process.env.TAVERN_HARNESS_PROJECT_DIR)
    : resolve(process.cwd());
}

export function standardSkillRoots() {
  const projectDir = standardSkillsProjectDir();
  const home = homedir();
  const candidates = [
    { scope: 'project', root: join(projectDir, '.agents', 'skills') },
    { scope: 'user', root: join(home, '.agents', 'skills') },
  ];
  const seen = new Set();
  return candidates.filter((entry) => {
    const key = resolve(entry.root);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function standardSkillRootContains(inputPath) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) return false;
  const variants = (value) => {
    const resolved = resolve(value);
    const result = [resolved];
    try {
      const real = realpathSync(value);
      if (real !== resolved) result.push(real);
    } catch {
      // The path may not exist yet; resolve() is still enough for containment checks.
    }
    return result;
  };
  const targets = variants(inputPath.trim());
  return standardSkillRoots().some((entry) => {
    const roots = variants(entry.root);
    return roots.some((root) => targets.some((target) => isInside(root, target)));
  });
}

export function standardSkillToken(scope, directoryName) {
  return `agents-${scope}.${directoryName}`;
}

export function parseStandardSkillToken(token) {
  if (typeof token !== 'string') return null;
  const match = TOKEN.exec(token);
  if (!match) return null;
  const directoryName = match[2];
  if (directoryName === '.' || directoryName === '..' || directoryName.includes('..')) return null;
  return { scope: match[1].toLowerCase(), directoryName };
}

export function resolveStandardSkillDirectory(token) {
  const parsed = parseStandardSkillToken(token);
  if (!parsed) return null;
  const entry = standardSkillRoots().find((root) => root.scope === parsed.scope);
  if (!entry || !existsSync(entry.root)) return null;
  const candidate = resolve(entry.root, parsed.directoryName);
  if (dirname(candidate) !== resolve(entry.root)) return null;
  if (!existsSync(candidate)) return null;
  let real;
  let realRoot;
  try {
    real = realpathSync(candidate);
    realRoot = realpathSync(entry.root);
  } catch {
    return null;
  }
  if (!isInside(realRoot, real) || !statSync(real).isDirectory()) return null;
  return real;
}

function readDirectoryFiles(root, directory = root, relative = '', files = [], state = { totalSize: 0 }) {
  for (const entryName of readdirSync(directory).sort()) {
    const absolute = join(directory, entryName);
    const relativePath = relative ? `${relative}/${entryName}` : entryName;
    const stats = lstatSync(absolute);
    if (stats.isSymbolicLink()) {
      throw new SkillServiceError('SYMLINK_NOT_ALLOWED', `Skill packages must not contain symbolic links: ${relativePath}`, 409);
    }
    if (stats.isDirectory()) {
      if (IGNORED_DIRECTORIES.has(entryName)) continue;
      readDirectoryFiles(root, absolute, relativePath, files, state);
      continue;
    }
    if (!stats.isFile()) continue;
    if (!relative && IGNORED_ROOT_FILES.has(entryName)) continue;
    if (files.length >= MAX_FILES) throw new SkillServiceError('INVALID_SOURCE', 'A Skill package must contain 1-1000 files', 413);
    if (stats.size > MAX_FILE_BYTES) throw new SkillServiceError('FILE_TOO_LARGE', `Skill file is too large: ${relativePath}`, 413);
    state.totalSize += stats.size;
    if (state.totalSize > MAX_TOTAL_BYTES) throw new SkillServiceError('PACKAGE_TOO_LARGE', 'Skill package exceeds 100 MB', 413);
    files.push({ path: relativePath, contentBase64: readFileSync(absolute).toString('base64') });
  }
  return files;
}

export function inspectStandardSkillDirectory(scope, directoryName, directoryPath) {
  const files = readDirectoryFiles(directoryPath);
  if (!files.some((file) => file.path === 'SKILL.md')) {
    throw new SkillServiceError('MISSING_ENTRY', 'Skill package must contain SKILL.md', 404);
  }
  const entry = files.find((file) => file.path === 'SKILL.md');
  const markdownBytes = Buffer.from(entry.contentBase64, 'base64');
  const markdown = new TextDecoder('utf-8', { fatal: true }).decode(markdownBytes);
  const metadata = parseSkillMarkdown(markdown).metadata;
  const qualifiedName = `agents/${scope}/${metadata.name}`;
  const inspection = inspectSkillPackage(files, { qualifiedName });
  return {
    ...inspection,
    qualifiedName,
    scope,
    directoryName,
    directoryPath,
    token: standardSkillToken(scope, directoryName),
  };
}

export function scanStandardSkills() {
  const skills = [];
  const seen = new Set();
  for (const entry of standardSkillRoots()) {
    if (!existsSync(entry.root)) continue;
    let names;
    try {
      names = readdirSync(entry.root).sort();
    } catch {
      continue;
    }
    for (const directoryName of names) {
      if (!DIRECTORY_NAME.test(directoryName)) continue;
      const directoryPath = join(entry.root, directoryName);
      try {
        if (!lstatSync(directoryPath).isDirectory()) continue;
        if (!existsSync(join(directoryPath, 'SKILL.md'))) continue;
        const inspection = inspectStandardSkillDirectory(entry.scope, directoryName, directoryPath);
        if (seen.has(inspection.qualifiedName)) continue;
        seen.add(inspection.qualifiedName);
        skills.push(inspection);
      } catch {
        // Invalid or unreadable standard Skill folders are skipped; local installations still report errors in the UI.
      }
    }
  }
  return skills;
}
