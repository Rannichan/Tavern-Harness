import { spawn } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import {
  parseStandardSkillToken,
  resolveStandardSkillDirectory,
  standardSkillRootContains,
  standardSkillsProjectDir,
} from './standard.mjs';
import { SkillServiceError } from './validator.mjs';

const DEFAULT_TIMEOUT_MS = 180_000;
const MAX_OUTPUT_CHARS = 200_000;
const MAX_MESSAGE_CHARS = 2_000;
const SOURCE_LENGTH_MAX = 2048;
const SEGMENT = /^[A-Za-z0-9_.-]+$/;
const TWO_SEGMENT_SOURCE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:@[A-Za-z0-9_.-]+)?$/;
const SUBPATH_SOURCE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function invalidSource(message = 'Skill source must be a public GitHub repository source') {
  return new SkillServiceError('INVALID_SKILL_SOURCE', message, 400);
}

function validShorthandSegment(segment) {
  return SEGMENT.test(segment) && segment !== '.' && segment !== '..';
}

function validUrlSegment(segment) {
  return SEGMENT.test(segment) && segment !== '.' && segment !== '..';
}

function normalizeUrlSource(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw invalidSource('Invalid GitHub URL');
  }
  if (
    url.protocol !== 'https:'
    || url.hostname.toLowerCase() !== 'github.com'
    || url.username
    || url.password
    || url.port
    || url.search
    || url.hash
  ) {
    throw invalidSource('Only public github.com HTTPS URLs without credentials or parameters are accepted');
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 2 || !parts.every(validUrlSegment)) throw invalidSource('GitHub URL must point to a repository or tree');
  if (parts.length > 2 && (parts[2] !== 'tree' || parts.length < 4)) {
    throw invalidSource('GitHub URL must point to a repository or tree');
  }
  return `https://github.com/${parts.join('/')}`;
}

export function normalizeSkillCliSource(input) {
  if (typeof input !== 'string' || input.length < 3 || input.length > SOURCE_LENGTH_MAX || /[\u0000-\u001f\u007f]/.test(input)) {
    throw invalidSource();
  }
  const source = input.trim();
  if (!source || /\s/.test(source) || source.startsWith('-')) {
    throw invalidSource('Skill source must not contain options, commands, or whitespace');
  }
  if (source.includes('://')) return normalizeUrlSource(source);
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(source)) throw invalidSource();
  if (TWO_SEGMENT_SOURCE.test(source)) {
    const [ownerRepo, refOrSkill] = source.split('@');
    for (const segment of ownerRepo.split('/')) if (!validShorthandSegment(segment)) throw invalidSource();
    if (refOrSkill === '.' || refOrSkill === '..') throw invalidSource();
    return source;
  }
  if (SUBPATH_SOURCE.test(source)) {
    if (!source.split('/').every(validShorthandSegment)) throw invalidSource();
    return source;
  }
  throw invalidSource('Use owner/repo, owner/repo@skill, owner/repo/subpath, or a public GitHub HTTPS URL');
}

export function normalizeSkillCliName(input) {
  if (input == null || input === '') return null;
  if (typeof input !== 'string') throw new SkillServiceError('INVALID_SKILL_NAME', 'Skill name must be a string', 400);
  const skill = input.trim();
  if (!skill || skill.startsWith('-') || skill.length > 128 || !SKILL_NAME.test(skill)) {
    throw new SkillServiceError('INVALID_SKILL_NAME', 'Skill name must use lowercase letters, numbers, and hyphens', 400);
  }
  return skill;
}

export function buildSkillCliRequest(input) {
  const source = normalizeSkillCliSource(input?.source);
  const skill = normalizeSkillCliName(input?.skill);
  const command = `npx skills add ${source}${skill ? ` --skill ${skill}` : ''} -g --agent universal -y`;
  const args = [
    '--yes', 'skills', 'add', source,
    ...(skill ? ['--skill', skill] : []),
    '-g',
    '--agent', 'universal', '-y', '--json',
  ];
  return { source, skill, command, args };
}

function clip(text, limit = MAX_OUTPUT_CHARS) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n... (output truncated)`;
}

function stripAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

function parseJsonResults(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  const candidates = [trimmed];
  const start = trimmed.indexOf('[');
  const end = trimmed.lastIndexOf(']');
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

function errorDetail(stdout, stderr, exitCode) {
  const entries = parseJsonResults(stdout);
  const failures = Array.isArray(entries)
    ? entries
      .filter((entry) => entry?.status === 'failed')
      .map((entry) => (typeof entry.error === 'string' && entry.error.trim() ? entry.error.trim() : typeof entry.name === 'string' ? entry.name : 'Installation failed'))
    : [];
  const text = failures.length > 0
    ? failures.join('; ')
    : stripAnsi(stderr).trim() || stripAnsi(stdout).trim() || `npx skills exited with code ${exitCode}`;
  return clip(text, MAX_MESSAGE_CHARS);
}

export function runNpxSkills(args, options = {}) {
  const cwd = options.cwd ?? standardSkillsProjectDir();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = options.env ?? process.env;
  return new Promise((resolve, reject) => {
    const isWindows = process.platform === 'win32';
    let child;
    try {
      child = spawn('npx', args, {
        cwd,
        env: { ...env, NO_COLOR: '1' },
        shell: isWindows,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      reject(new SkillServiceError('SKILL_CLI_UNAVAILABLE', `Unable to run npx skills: ${error instanceof Error ? error.message : String(error)}`, 502));
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new SkillServiceError('SKILL_CLI_TIMEOUT', 'Timed out running npx skills add', 504));
    }, timeoutMs);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => { stdout = clip(stdout + String(chunk)); });
    child.stderr?.on('data', (chunk) => { stderr = clip(stderr + String(chunk)); });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new SkillServiceError('SKILL_CLI_UNAVAILABLE', `Unable to run npx skills: ${error.message}`, 502));
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: typeof code === 'number' ? code : 1, signal, stdout, stderr });
    });
  });
}

export async function installSkillWithCli(input, deps = {}) {
  const request = buildSkillCliRequest(input);
  const cwd = deps.cwd ?? standardSkillsProjectDir();
  const run = deps.run ?? runNpxSkills;
  const result = await run(request.args, {
    cwd,
    timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  const entries = parseJsonResults(result.stdout);
  const failureMessages = Array.isArray(entries)
    ? entries.filter((entry) => entry?.status === 'failed')
    : [];
  if (result.exitCode !== 0 || failureMessages.length > 0 || !Array.isArray(entries)) {
    throw new SkillServiceError(
      'SKILL_CLI_INSTALL_FAILED',
      errorDetail(result.stdout, result.stderr, result.exitCode),
      400,
    );
  }
  const installedEntries = entries.filter((entry) => entry?.status === 'installed');
  const misplaced = installedEntries.flatMap((entry) => {
    const raw = typeof entry.path === 'string' ? entry.path.trim() : '';
    if (!raw) return [];
    const target = isAbsolute(raw) ? raw : resolve(cwd, raw);
    return standardSkillRootContains(target) ? [] : [target];
  });
  if (misplaced.length > 0) {
    throw new SkillServiceError(
      'SKILL_CLI_WRONG_DIRECTORY',
      `npx skills add installed outside the standard Skill directories: ${misplaced.join(', ')}`,
      400,
    );
  }
  const installed = installedEntries
    .map((entry) => {
      if (typeof entry.name === 'string' && entry.name.trim()) return entry.name.trim();
      if (typeof entry.path === 'string' && entry.path.trim()) {
        const parts = entry.path.trim().split(/[\\/]/).filter(Boolean);
        return parts.at(-1) ?? null;
      }
      return null;
    })
    .filter(Boolean);
  if (installed.length === 0) {
    throw new SkillServiceError('SKILL_CLI_INSTALL_FAILED', 'npx skills add installed no Skills', 400);
  }
  return { command: request.command, installed, results: entries };
}

export function buildSkillRemoveCliRequest(input) {
  const token = parseStandardSkillToken(input?.installPath);
  if (!token) throw new SkillServiceError('INVALID_SKILL_INSTALL_PATH', 'Standard Skill install path is invalid', 400);
  const isGlobal = token.scope === 'user';
  const command = `npx skills remove ${token.directoryName}${isGlobal ? ' -g' : ''} --agent universal -y`;
  const args = [
    '--yes', 'skills', 'remove', token.directoryName,
    ...(isGlobal ? ['-g'] : []),
    '--agent', 'universal', '-y',
  ];
  return { scope: token.scope, directoryName: token.directoryName, command, args };
}

export async function removeSkillWithCli(input, deps = {}) {
  const request = buildSkillRemoveCliRequest(input);
  const cwd = deps.cwd ?? standardSkillsProjectDir();
  const run = deps.run ?? runNpxSkills;
  const result = await run(request.args, {
    cwd,
    timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  if (result.exitCode !== 0) {
    throw new SkillServiceError(
      'SKILL_CLI_REMOVE_FAILED',
      errorDetail(result.stdout, result.stderr, result.exitCode),
      400,
    );
  }
  if (resolveStandardSkillDirectory(input.installPath)) {
    throw new SkillServiceError('SKILL_CLI_REMOVE_FAILED', 'npx skills remove did not remove the Skill directory', 400);
  }
  return { command: request.command, removed: [request.directoryName] };
}
