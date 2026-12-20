import {
  SKILL_CAPABILITIES,
  SkillValidationError,
  type SkillActivationMode,
  type SkillCapability,
  type SkillFrontMatter,
} from './skillTypes';

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const ACTIVATION_MODES = new Set<SkillActivationMode>(['auto', 'manual', 'disabled']);
const CAPABILITIES = new Set<string>(SKILL_CAPABILITIES);

function stripComment(value: string): string {
  let quote: string | null = null;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if ((char === '"' || char === "'") && value[i - 1] !== '\\') quote = quote === char ? null : quote ?? char;
    if (char === '#' && quote == null && (i === 0 || /\s/.test(value[i - 1]))) return value.slice(0, i).trimEnd();
  }
  return value;
}

function scalar(raw: string): string | boolean | number | null {
  const value = stripComment(raw).trim();
  if (!value) return '';
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith('[') && value.endsWith(']')) {
    return value.slice(1, -1).split(',').map((item) => String(scalar(item)).trim()).filter(Boolean).join('\u0000');
  }
  return value;
}

function parseYamlSubset(source: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const stack: Array<{ indent: number; value: Record<string, unknown> | unknown[] }> = [{ indent: -1, value: root }];
  const lines = source.replace(/\r\n?/g, '\n').split('\n');

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue;
    if (/\t/.test(rawLine.slice(0, rawLine.length - rawLine.trimStart().length))) {
      throw new SkillValidationError('INVALID_FRONT_MATTER', 'Front Matter 缩进不能使用制表符');
    }
    const indent = rawLine.length - rawLine.trimStart().length;
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].value;
    const line = rawLine.trim();

    if (line.startsWith('- ')) {
      if (!Array.isArray(parent)) throw new SkillValidationError('INVALID_FRONT_MATTER', `第 ${index + 1} 行列表位置无效`);
      parent.push(scalar(line.slice(2)));
      continue;
    }

    const match = /^([A-Za-z][A-Za-z0-9_-]*):(?:\s*(.*))?$/.exec(line);
    if (!match || Array.isArray(parent)) throw new SkillValidationError('INVALID_FRONT_MATTER', `第 ${index + 1} 行不是有效字段`);
    const [, key, rest = ''] = match;
    if (Object.hasOwn(parent, key)) throw new SkillValidationError('INVALID_FRONT_MATTER', `字段 ${key} 重复`);
    if (rest.trim()) {
      const value = scalar(rest);
      parent[key] = typeof value === 'string' && value.includes('\u0000') ? value.split('\u0000') : value;
      continue;
    }

    let nextLine = '';
    for (let next = index + 1; next < lines.length; next += 1) {
      if (lines[next].trim() && !lines[next].trimStart().startsWith('#')) { nextLine = lines[next]; break; }
    }
    const child: Record<string, unknown> | unknown[] = nextLine.trimStart().startsWith('- ') ? [] : {};
    parent[key] = child;
    stack.push({ indent, value: child });
  }
  return root;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function requiredString(value: unknown, code: 'MISSING_NAME' | 'MISSING_VERSION' | 'MISSING_DESCRIPTION', field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new SkillValidationError(code, `缺少必填字段 ${field}`);
  return value.trim();
}

function stringArray(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new SkillValidationError('INVALID_FRONT_MATTER', '列表字段必须只包含字符串');
  }
  return value.map((item) => item.trim()).filter(Boolean);
}

export function parseSkillFrontMatter(markdown: string): { metadata: SkillFrontMatter; body: string } {
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) throw new SkillValidationError('INVALID_FRONT_MATTER', 'SKILL.md 必须以 YAML Front Matter 开始');
  const end = normalized.indexOf('\n---\n', 4);
  if (end < 0) throw new SkillValidationError('INVALID_FRONT_MATTER', 'SKILL.md 缺少 Front Matter 结束标记');
  const values = parseYamlSubset(normalized.slice(4, end));
  const body = normalized.slice(end + 5).trim();

  const name = requiredString(values.name, 'MISSING_NAME', 'name');
  if (!NAME_PATTERN.test(name)) throw new SkillValidationError('INVALID_NAME', 'name 只能包含小写字母、数字和连字符');
  const metadata = record(values.metadata);
  const versionValue = values.version != null && values.version !== '' ? values.version : metadata.version;
  const version = versionValue == null || versionValue === ''
    ? '0.0.0'
    : requiredString(versionValue, 'MISSING_VERSION', 'version');
  if (!VERSION_PATTERN.test(version)) throw new SkillValidationError('INVALID_VERSION', 'version 必须是语义化版本');
  const description = requiredString(values.description, 'MISSING_DESCRIPTION', 'description');
  const activationValue = record(values.activation).mode ?? 'manual';
  if (typeof activationValue !== 'string' || !ACTIVATION_MODES.has(activationValue as SkillActivationMode)) {
    throw new SkillValidationError('INVALID_ACTIVATION_MODE', 'activation.mode 必须是 auto、manual 或 disabled');
  }

  const permissions = stringArray(values.permissions);
  for (const capability of permissions) {
    if (!CAPABILITIES.has(capability)) throw new SkillValidationError('UNKNOWN_CAPABILITY', `未知 Capability：${capability}`);
  }
  const tools = stringArray(record(values.requires).tools);
  for (const tool of tools) {
    if (!TOOL_NAME_PATTERN.test(tool)) throw new SkillValidationError('INVALID_REQUIRED_TOOL', `无效工具名称：${tool}`);
  }

  const optionalString = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
  return {
    metadata: {
      name,
      version,
      description,
      displayName: optionalString(values.displayName),
      author: optionalString(values.author) ?? optionalString(metadata.author),
      license: optionalString(values.license),
      compatibility: optionalString(values.compatibility),
      activation: { mode: activationValue as SkillActivationMode },
      permissions: [...new Set(permissions)] as SkillCapability[],
      requires: { tools: [...new Set(tools)] },
    },
    body,
  };
}
