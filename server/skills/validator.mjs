import { createHash } from 'node:crypto';

export const SKILL_CAPABILITIES = new Set([
  'workspace.read', 'workspace.write', 'workspace.display', 'shell.execute', 'network.public',
  'tavern.character.read', 'tavern.character.write', 'tavern.lorebook.read', 'tavern.lorebook.write',
  'tavern.session.create', 'image.generate',
]);

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TOOL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const ACTIVATION_MODES = new Set(['auto', 'manual', 'disabled']);
const MAX_SKILL_MARKDOWN_BYTES = 200 * 1024;

export class SkillServiceError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'SkillServiceError';
    this.code = code;
    this.status = status;
  }
}

function scalar(raw) {
  const value = raw.trim();
  if (!value) return '';
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) return value.slice(1, -1);
  return value;
}

function parseFrontMatterYaml(source) {
  const root = {};
  const stack = [{ indent: -1, value: root }];
  for (const [index, rawLine] of source.replace(/\r\n?/g, '\n').split('\n').entries()) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    while (stack.length > 1 && indent <= stack.at(-1).indent) stack.pop();
    const parent = stack.at(-1).value;
    const line = rawLine.trim();
    if (line.startsWith('- ')) {
      if (!Array.isArray(parent)) throw new SkillServiceError('INVALID_FRONT_MATTER', `Invalid list at line ${index + 1}`);
      parent.push(scalar(line.slice(2)));
      continue;
    }
    const match = /^([A-Za-z][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(line);
    if (!match || Array.isArray(parent)) throw new SkillServiceError('INVALID_FRONT_MATTER', `Invalid field at line ${index + 1}`);
    const [, key, rest = ''] = match;
    if (Object.hasOwn(parent, key)) throw new SkillServiceError('INVALID_FRONT_MATTER', `Duplicate field: ${key}`);
    if (rest.trim()) {
      parent[key] = scalar(rest);
      continue;
    }
    let nextLine = '';
    for (const candidate of source.replace(/\r\n?/g, '\n').split('\n').slice(index + 1)) {
      if (candidate.trim() && !candidate.trimStart().startsWith('#')) { nextLine = candidate; break; }
    }
    const child = nextLine.trimStart().startsWith('- ') ? [] : {};
    parent[key] = child;
    stack.push({ indent, value: child });
  }
  return root;
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function stringList(value, field) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new SkillServiceError('INVALID_FRONT_MATTER', `${field} must be a string list`);
  return [...new Set(value.map((item) => item.trim()).filter(Boolean))];
}

export function parseSkillMarkdown(markdown) {
  if (typeof markdown !== 'string') throw new SkillServiceError('INVALID_SOURCE', 'SKILL.md content is required');
  if (Buffer.byteLength(markdown, 'utf8') > MAX_SKILL_MARKDOWN_BYTES) throw new SkillServiceError('SKILL_MARKDOWN_TOO_LARGE', 'SKILL.md exceeds 200 KB');
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) throw new SkillServiceError('INVALID_FRONT_MATTER', 'SKILL.md must begin with YAML Front Matter');
  const end = normalized.indexOf('\n---\n', 4);
  if (end < 0) throw new SkillServiceError('INVALID_FRONT_MATTER', 'SKILL.md Front Matter is not closed');
  const values = parseFrontMatterYaml(normalized.slice(4, end));
  const required = (field, code) => {
    const value = values[field];
    if (typeof value !== 'string' || !value.trim()) throw new SkillServiceError(code, `Missing required field: ${field}`);
    return value.trim();
  };
  const name = required('name', 'MISSING_NAME');
  if (!NAME_PATTERN.test(name)) throw new SkillServiceError('INVALID_NAME', 'Skill name must use lowercase letters, numbers, and hyphens');
  const version = required('version', 'MISSING_VERSION');
  if (!VERSION_PATTERN.test(version)) throw new SkillServiceError('INVALID_VERSION', 'Skill version must be semantic');
  const description = required('description', 'MISSING_DESCRIPTION');
  const activationMode = object(values.activation).mode ?? 'manual';
  if (!ACTIVATION_MODES.has(activationMode)) throw new SkillServiceError('INVALID_ACTIVATION_MODE', 'Invalid activation mode');
  const permissions = stringList(values.permissions, 'permissions');
  for (const capability of permissions) if (!SKILL_CAPABILITIES.has(capability)) throw new SkillServiceError('UNKNOWN_CAPABILITY', `Unknown Capability: ${capability}`);
  const requiredTools = stringList(object(values.requires).tools, 'requires.tools');
  for (const tool of requiredTools) if (!TOOL_PATTERN.test(tool)) throw new SkillServiceError('INVALID_REQUIRED_TOOL', `Invalid tool name: ${tool}`);
  return {
    metadata: {
      name, version, description,
      displayName: typeof values.displayName === 'string' ? values.displayName.trim() : '',
      author: typeof values.author === 'string' ? values.author.trim() : '',
      license: typeof values.license === 'string' ? values.license.trim() : '',
      compatibility: typeof values.compatibility === 'string' ? values.compatibility.trim() : '',
      activation: { mode: activationMode }, permissions, requires: { tools: requiredTools },
    },
    instructions: normalized.slice(end + 5).trim(),
    normalized,
  };
}

export function inspectSingleSkillMarkdown(markdown) {
  const parsed = parseSkillMarkdown(markdown);
  const hash = `sha256-${createHash('sha256').update(parsed.normalized).digest('base64')}`;
  return {
    qualifiedName: `local/${parsed.metadata.name}`,
    metadata: parsed.metadata,
    manifest: { schemaVersion: 1, entry: 'SKILL.md' },
    permissions: parsed.metadata.permissions,
    requiredTools: parsed.metadata.requires.tools,
    contributedTools: [],
    files: [{ path: 'SKILL.md', size: Buffer.byteLength(parsed.normalized), category: 'entry' }],
    totalSize: Buffer.byteLength(parsed.normalized),
    integrityHash: hash,
    warnings: [],
    skillMarkdown: parsed.normalized,
  };
}
