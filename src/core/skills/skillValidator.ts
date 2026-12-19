import { estimateTokensFromChars } from '../stats';
import { parseSkillFrontMatter } from './skillFrontMatter';
import { contributedToolPaths, parseSkillManifest } from './skillManifest';
import {
  DEFAULT_SKILL_VALIDATION_LIMITS,
  SkillValidationError,
  type SkillInspection,
  type SkillInspectionFile,
  type SkillPackageFile,
  type SkillSourceType,
  type SkillValidationLimits,
} from './skillTypes';

const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });
const MAX_SKILL_INSTRUCTION_CHARS = 40_000;
const RESERVED_SEGMENTS = new Set(['.', '..']);
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function normalizePath(input: string): string {
  const path = input.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\0')) {
    throw new SkillValidationError('INVALID_PATH', `无效包路径：${input}`, input);
  }
  const segments = path.split('/');
  if (segments.some((part) => !part || RESERVED_SEGMENTS.has(part) || WINDOWS_RESERVED.test(part) || /[<>:"|?*]/.test(part))) {
    throw new SkillValidationError('INVALID_PATH', `不安全或不兼容的包路径：${input}`, input);
  }
  return segments.join('/');
}

function fileText(file: SkillPackageFile, path: string): string {
  if (typeof file.content === 'string') return file.content;
  if (file.content instanceof Uint8Array) {
    try { return TEXT_DECODER.decode(file.content); } catch { throw new SkillValidationError('INVALID_TEXT_ENCODING', `${path} 必须使用 UTF-8 编码`, path); }
  }
  throw new SkillValidationError('INVALID_TEXT_ENCODING', `${path} 缺少可读取内容`, path);
}

function category(path: string): SkillInspectionFile['category'] {
  if (path === 'SKILL.md') return 'entry';
  if (path === 'manifest.json') return 'manifest';
  if (path.startsWith('references/')) return 'reference';
  if (path.startsWith('scripts/')) return 'script';
  if (path.startsWith('tools/')) return 'tool';
  if (path.startsWith('assets/')) return 'asset';
  return 'unknown';
}

function stableHash(input: string): string {
  let left = 0x811c9dc5;
  let right = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    left = Math.imul(left ^ code, 0x01000193);
    right = Math.imul(right ^ code, 0x85ebca6b);
  }
  const hex = (value: number) => (value >>> 0).toString(16).padStart(8, '0');
  return `fnv128-${hex(left)}${hex(right)}${hex(left ^ right)}${hex(Math.imul(left, right))}`;
}

function qualifiedName(name: string, sourceType: SkillSourceType, sourceUri?: string | null): string {
  if (sourceType === 'git' && sourceUri) {
    try {
      const url = new URL(sourceUri);
      if (url.protocol === 'https:' && url.hostname.toLowerCase() === 'github.com') {
        const path = url.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
        if (path) return `github.com/${path}/${name}`.replace(/\/+/g, '/');
      }
    } catch { /* fall back to local namespace */ }
  }
  return `${sourceType === 'builtin' ? 'builtin' : 'local'}/${name}`;
}

export interface InspectSkillPackageOptions {
  sourceType?: SkillSourceType;
  sourceUri?: string | null;
  archiveSize?: number;
  limits?: Partial<SkillValidationLimits>;
}

export function inspectSkillPackage(files: SkillPackageFile[], options: InspectSkillPackageOptions = {}): SkillInspection {
  const limits = { ...DEFAULT_SKILL_VALIDATION_LIMITS, ...options.limits };
  if (options.archiveSize != null && options.archiveSize > limits.maxArchiveBytes) {
    throw new SkillValidationError('PACKAGE_TOO_LARGE', '压缩包超过大小限制');
  }
  if (files.length > limits.maxFiles) throw new SkillValidationError('TOO_MANY_FILES', 'Skill 文件数量超过限制');

  const normalized = new Map<string, SkillPackageFile>();
  let totalSize = 0;
  for (const file of files) {
    const path = normalizePath(file.path);
    if (file.kind === 'symlink') throw new SkillValidationError('SYMLINK_NOT_ALLOWED', `不允许符号链接：${path}`, path);
    if (normalized.has(path)) throw new SkillValidationError(path === 'SKILL.md' ? 'DUPLICATE_ENTRY' : 'INVALID_PATH', `重复包路径：${path}`, path);
    if (path.split('/').length > limits.maxDepth) throw new SkillValidationError('DIRECTORY_TOO_DEEP', `目录层级超过限制：${path}`, path);
    if (!Number.isSafeInteger(file.size) || file.size < 0) throw new SkillValidationError('INVALID_PATH', `文件大小无效：${path}`, path);
    if (file.size > limits.maxTextFileBytes && /\.(?:md|json|txt|ya?ml|js|ts)$/i.test(path)) {
      throw new SkillValidationError('FILE_TOO_LARGE', `文本文件超过大小限制：${path}`, path);
    }
    if (path === 'SKILL.md' && file.size > limits.maxSkillMarkdownBytes) {
      throw new SkillValidationError('SKILL_MARKDOWN_TOO_LARGE', 'SKILL.md 超过大小限制', path);
    }
    totalSize += file.size;
    if (totalSize > limits.maxExtractedBytes) throw new SkillValidationError('PACKAGE_TOO_LARGE', 'Skill 解压后总大小超过限制');
    normalized.set(path, { ...file, path });
  }

  const entry = normalized.get('SKILL.md');
  if (!entry) throw new SkillValidationError('MISSING_ENTRY', 'Skill 包根目录缺少 SKILL.md');
  const manifestFile = normalized.get('manifest.json');
  const { metadata, body } = parseSkillFrontMatter(fileText(entry, 'SKILL.md'));
  if (body.length > MAX_SKILL_INSTRUCTION_CHARS) {
    throw new SkillValidationError('SKILL_INSTRUCTIONS_TOO_LARGE', `Skill 指令超过 ${MAX_SKILL_INSTRUCTION_CHARS} 字符限制`, 'SKILL.md');
  }
  const manifest = parseSkillManifest(manifestFile ? fileText(manifestFile, 'manifest.json') : undefined);
  const contributedTools = contributedToolPaths(manifest).map(normalizePath);
  for (const path of contributedTools) {
    if (!normalized.has(path)) throw new SkillValidationError('INVALID_MANIFEST', `贡献工具文件不存在：${path}`, path);
  }

  const inspectedFiles = [...normalized.values()].map((file) => ({ path: file.path, size: file.size, category: category(file.path) }));
  inspectedFiles.sort((a, b) => a.path.localeCompare(b.path));
  const warnings: string[] = [];
  if (inspectedFiles.some((file) => file.category === 'script')) warnings.push('包中包含脚本；当前阶段不会执行。');
  if (contributedTools.length) warnings.push('包中声明了贡献工具；当前阶段不会注册或执行。');
  if (inspectedFiles.some((file) => file.category === 'unknown')) warnings.push('包中包含未知文件。');
  const sourceType = options.sourceType ?? 'local';
  const canonical = inspectedFiles.map((file) => `${file.path}\0${file.size}\0${typeof normalized.get(file.path)?.content === 'string' ? normalized.get(file.path)?.content : ''}`).join('\n');

  return {
    qualifiedName: qualifiedName(metadata.name, sourceType, options.sourceUri),
    metadata,
    manifest,
    instructions: body,
    permissions: metadata.permissions,
    requiredTools: metadata.requires.tools,
    contributedTools,
    files: inspectedFiles,
    totalSize,
    instructionChars: body.length,
    estimatedTokens: estimateTokensFromChars(body.length),
    integrityHash: stableHash(canonical),
    warnings,
  };
}

export function inspectSkillMarkdown(markdown: string, options: Omit<InspectSkillPackageOptions, 'archiveSize'> = {}): SkillInspection {
  const size = new TextEncoder().encode(markdown).byteLength;
  return inspectSkillPackage([{ path: 'SKILL.md', size, content: markdown }], options);
}
