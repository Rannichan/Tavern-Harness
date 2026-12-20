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
export const MAX_SKILL_INSTRUCTION_CHARS = 40_000;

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
  const metadata = object(values.metadata);
  const versionValue = values.version != null && values.version !== '' ? values.version : metadata.version;
  if (versionValue != null && versionValue !== '' && (typeof versionValue !== 'string' || !versionValue.trim())) {
    throw new SkillServiceError('MISSING_VERSION', 'Missing required field: version');
  }
  const version = typeof versionValue === 'string' && versionValue.trim() ? versionValue.trim() : '0.0.0';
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
      author: typeof values.author === 'string' ? values.author.trim() : typeof metadata.author === 'string' ? metadata.author.trim() : '',
      license: typeof values.license === 'string' ? values.license.trim() : '',
      compatibility: typeof values.compatibility === 'string' ? values.compatibility.trim() : '',
      activation: { mode: activationMode }, permissions, requires: { tools: requiredTools },
    },
    instructions: normalized.slice(end + 5).trim(),
    normalized,
  };
}

function callableToolName(qualifiedName, localName) {
  const namespace = qualifiedName.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36);
  const name = localName.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20);
  return `skill_${namespace}_${name}`.slice(0, 64);
}

function parseManifest(raw) {
  if (raw == null) return { schemaVersion: 1, entry: 'SKILL.md' };
  let manifest;
  try { manifest = JSON.parse(raw); } catch { throw new SkillServiceError('INVALID_MANIFEST', 'manifest.json must be valid JSON'); }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new SkillServiceError('INVALID_MANIFEST', 'manifest.json must be an object');
  if (manifest.schemaVersion !== 1) throw new SkillServiceError('UNSUPPORTED_SCHEMA_VERSION', `Unsupported manifest schemaVersion: ${String(manifest.schemaVersion)}`);
  if (manifest.entry !== 'SKILL.md') throw new SkillServiceError('INVALID_ENTRY', 'manifest entry must be SKILL.md');
  if (manifest.contributes?.tools != null && (!Array.isArray(manifest.contributes.tools) || manifest.contributes.tools.some((path) => typeof path !== 'string'))) {
    throw new SkillServiceError('INVALID_MANIFEST', 'contributes.tools must be a string list');
  }
  return manifest;
}

function normalizePackagePath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.startsWith('/') || path.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new SkillServiceError('INVALID_PATH', `Invalid Skill package path: ${String(path)}`);
  }
  return path;
}

function parseContributedDefinitions(raw, qualifiedName) {
  let value;
  try { value = JSON.parse(raw); } catch { throw new SkillServiceError('INVALID_TOOL_DEFINITION', 'Contributed tool definitions must be valid JSON'); }
  const items = Array.isArray(value) ? value : Array.isArray(value?.tools) ? value.tools : [value];
  const result = [];
  for (const item of items) {
    const fn = item?.type === 'function' ? item.function : item;
    const localName = fn?.name;
    const execution = item?.execution ?? fn?.execution;
    if (typeof localName !== 'string' || !TOOL_PATTERN.test(localName) || typeof fn?.description !== 'string' || !fn.parameters || typeof fn.parameters !== 'object') {
      throw new SkillServiceError('INVALID_TOOL_DEFINITION', 'Each contributed tool requires name, description, and parameters');
    }
    if (!execution || !['template', 'http_get', 'javascript', 'shell'].includes(execution.type)) {
      throw new SkillServiceError('INVALID_TOOL_RUNTIME', `Unsupported runtime for contributed tool: ${localName}`);
    }
    const toolName = callableToolName(qualifiedName, localName);
    result.push({
      toolName,
      localName,
      definitionJson: JSON.stringify({ type: 'function', function: { name: toolName, description: fn.description, parameters: fn.parameters } }),
      executionJson: JSON.stringify(execution),
    });
  }
  if (new Set(result.map((item) => item.toolName)).size !== result.length) throw new SkillServiceError('DUPLICATE_TOOL', 'Contributed tool names collide after namespacing');
  return result;
}

function decodePackageFile(file, path) {
  if (typeof file.content === 'string' && file.contentBase64 == null) return Buffer.from(file.content, 'utf8');
  if (typeof file.contentBase64 !== 'string' || file.content != null || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.contentBase64)) {
    throw new SkillServiceError('INVALID_SOURCE', `File content is required for ${path}`);
  }
  return Buffer.from(file.contentBase64, 'base64');
}

function utf8PackageText(content, path) {
  const text = new TextDecoder('utf-8', { fatal: true });
  try { return text.decode(content); } catch { throw new SkillServiceError('INVALID_TEXT_ENCODING', `${path} must use UTF-8 encoding`); }
}

export function inspectSkillPackage(files, options = {}) {
  if (!Array.isArray(files) || files.length === 0 || files.length > 1_000) throw new SkillServiceError('INVALID_SOURCE', 'A Skill package must contain 1-1000 files');
  const normalized = new Map();
  let totalSize = 0;
  for (const file of files) {
    const path = normalizePackagePath(file?.path);
    if (normalized.has(path)) throw new SkillServiceError('INVALID_PATH', `Duplicate Skill package path: ${path}`);
    const content = decodePackageFile(file, path);
    const size = content.byteLength;
    const textFile = /\.(?:md|json|txt|ya?ml|js|mjs|cjs|ts|tsx|jsx|py|sh|css|html|xml|svg)$/i.test(path);
    if (size > 2 * 1024 * 1024 && textFile) {
      throw new SkillServiceError('FILE_TOO_LARGE', `Skill text file exceeds 2 MB: ${path}`);
    }
    if (size > 100 * 1024 * 1024) throw new SkillServiceError('FILE_TOO_LARGE', `Skill file exceeds 100 MB: ${path}`);
    totalSize += size;
    if (totalSize > 100 * 1024 * 1024) throw new SkillServiceError('PACKAGE_TOO_LARGE', 'Skill package exceeds 100 MB');
    normalized.set(path, content);
  }
  const skillMarkdownBytes = normalized.get('SKILL.md');
  if (skillMarkdownBytes == null) throw new SkillServiceError('MISSING_ENTRY', 'Skill package must contain SKILL.md');
  const skillMarkdown = utf8PackageText(skillMarkdownBytes, 'SKILL.md');
  const parsed = parseSkillMarkdown(skillMarkdown);
  if (parsed.instructions.length > MAX_SKILL_INSTRUCTION_CHARS) {
    throw new SkillServiceError(
      'SKILL_INSTRUCTIONS_TOO_LARGE',
      `Skill instructions exceed the ${MAX_SKILL_INSTRUCTION_CHARS}-character limit`,
      413,
    );
  }
  const manifestBytes = normalized.get('manifest.json');
  const manifest = parseManifest(manifestBytes == null ? undefined : utf8PackageText(manifestBytes, 'manifest.json'));
  const contributedPaths = [...new Set(manifest.contributes?.tools ?? [])].map(normalizePackagePath);
  const qualifiedName = typeof options.qualifiedName === 'string' ? options.qualifiedName : `local/${parsed.metadata.name}`;
  const contributedToolDefinitions = contributedPaths.flatMap((path) => {
    const content = normalized.get(path);
    if (content == null) throw new SkillServiceError('INVALID_MANIFEST', `Contributed tool file is missing: ${path}`);
    return parseContributedDefinitions(utf8PackageText(content, path), qualifiedName);
  });
  const canonical = [...normalized].sort(([a], [b]) => a.localeCompare(b)).flatMap(([path, content]) => [
    Buffer.from(`${path}\0${content.byteLength}\0`, 'utf8'),
    content,
  ]);
  return {
    qualifiedName,
    metadata: parsed.metadata,
    manifest,
    permissions: parsed.metadata.permissions,
    requiredTools: parsed.metadata.requires.tools,
    contributedTools: contributedPaths,
    contributedToolDefinitions,
    files: [...normalized].map(([path, content]) => ({
      path,
      size: content.byteLength,
      category: path === 'SKILL.md' ? 'entry' : path === 'manifest.json' ? 'manifest' : path.startsWith('tools/') ? 'tool' : path.startsWith('scripts/') ? 'script' : path.startsWith('assets/') ? 'asset' : path.startsWith('references/') ? 'reference' : 'unknown',
    })),
    totalSize,
    instructionChars: parsed.instructions.length,
    estimatedTokens: Math.max(1, Math.round(parsed.instructions.length / 3.8)),
    integrityHash: `sha256-${createHash('sha256').update(Buffer.concat(canonical)).digest('base64')}`,
    warnings: [
      ...([...normalized.keys()].some((path) => path.startsWith('scripts/')) ? ['Package contains scripts. They are installed read-only and are not run during installation.'] : []),
      ...(contributedPaths.length ? ['Package contributes executable tools. Runtime capability checks apply.'] : []),
    ],
    skillMarkdown: parsed.normalized,
    packageFiles: Object.fromEntries(normalized),
  };
}

export function inspectSingleSkillMarkdown(markdown) {
  return inspectSkillPackage([{ path: 'SKILL.md', content: markdown }]);
}
