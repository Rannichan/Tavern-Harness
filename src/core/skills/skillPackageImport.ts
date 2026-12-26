import { unzipSync } from 'fflate';
import { DEFAULT_SKILL_VALIDATION_LIMITS } from './skillTypes';

const MAX_SKILL_FILES = 1_000;
const MAX_SKILL_PACKAGE_BYTES = 100 * 1024 * 1024;

export interface SkillPackageInput {
  file: Blob;
  path: string;
}

interface SkillPackageSourceFile {
  path: string;
  contentBase64: string;
}

export interface SkillZipEntry {
  path: string;
  bytes: Uint8Array;
}

export type SkillZipErrorCode =
  | 'ARCHIVE_TOO_LARGE'
  | 'INVALID_ARCHIVE'
  | 'EMPTY_ARCHIVE'
  | 'TOO_MANY_FILES'
  | 'EXTRACTED_TOO_LARGE'
  | 'UNSAFE_PATH'
  | 'DUPLICATE_PATH'
  | 'TOO_DEEP';

export class SkillZipError extends Error {
  readonly code: SkillZipErrorCode;

  constructor(code: SkillZipErrorCode, message: string) {
    super(message);
    this.name = 'SkillZipError';
    this.code = code;
  }
}

function normalizeSkillPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '');
}

function normalizeZipPath(name: string): string {
  return normalizeSkillPath(name).replace(/^(?:\.\/)+/, '');
}

function assertSafeZipPath(path: string): void {
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\0')) {
    throw new SkillZipError('UNSAFE_PATH', `Unsafe path in Skill ZIP: ${path || '(empty)'}`);
  }
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new SkillZipError('UNSAFE_PATH', `Unsafe path in Skill ZIP: ${path}`);
  }
  if (segments.length > DEFAULT_SKILL_VALIDATION_LIMITS.maxDepth) {
    throw new SkillZipError('TOO_DEEP', `Skill ZIP path is too deep: ${path}`);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let result = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    result += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(result);
}

export function folderSkillPackageInputs(files: File[]): SkillPackageInput[] {
  return files.map((file) => ({
    file,
    path: normalizeSkillPath(file.webkitRelativePath || file.name),
  }));
}

export function skillZipFromSelection(files: File[]): File | null {
  if (files.length !== 1 || files[0].webkitRelativePath) return null;
  return /\.zip$/i.test(files[0].name) ? files[0] : null;
}

export function extractSkillZipBytes(bytes: Uint8Array): SkillZipEntry[] {
  const limits = DEFAULT_SKILL_VALIDATION_LIMITS;
  if (bytes.byteLength > limits.maxArchiveBytes) {
    throw new SkillZipError('ARCHIVE_TOO_LARGE', `Skill ZIP exceeds ${limits.maxArchiveBytes} bytes`);
  }

  const seen = new Set<string>();
  let fileCount = 0;
  let declaredSize = 0;
  let archive: Record<string, Uint8Array>;
  try {
    archive = unzipSync(bytes, {
      filter: (entry) => {
        if (entry.name.endsWith('/') || ((entry.attrs >>> 16) & 0o170000) === 0o040000) return false;
        const path = normalizeZipPath(entry.name);
        assertSafeZipPath(path);
        if (seen.has(path)) throw new SkillZipError('DUPLICATE_PATH', `Duplicate path in Skill ZIP: ${path}`);
        seen.add(path);
        fileCount += 1;
        if (fileCount > limits.maxFiles) {
          throw new SkillZipError('TOO_MANY_FILES', `Skill ZIP contains more than ${limits.maxFiles} files`);
        }
        declaredSize += entry.originalSize;
        if (!Number.isSafeInteger(declaredSize) || declaredSize > limits.maxExtractedBytes) {
          throw new SkillZipError('EXTRACTED_TOO_LARGE', `Skill ZIP expands beyond ${limits.maxExtractedBytes} bytes`);
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof SkillZipError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new SkillZipError('INVALID_ARCHIVE', `The Skill ZIP is invalid or corrupted: ${detail}`);
  }

  if (fileCount === 0) throw new SkillZipError('EMPTY_ARCHIVE', 'The Skill ZIP does not contain any files');

  const entries: SkillZipEntry[] = [];
  let actualSize = 0;
  for (const [path, bytes] of Object.entries(archive)) {
    actualSize += bytes.byteLength;
    if (actualSize > limits.maxExtractedBytes) {
      throw new SkillZipError('EXTRACTED_TOO_LARGE', `Skill ZIP expands beyond ${limits.maxExtractedBytes} bytes`);
    }
    entries.push({ path: normalizeZipPath(path), bytes });
  }
  return entries;
}

export async function extractSkillZip(file: Blob): Promise<SkillZipEntry[]> {
  if (file.size > DEFAULT_SKILL_VALIDATION_LIMITS.maxArchiveBytes) {
    throw new SkillZipError(
      'ARCHIVE_TOO_LARGE',
      `Skill ZIP exceeds ${DEFAULT_SKILL_VALIDATION_LIMITS.maxArchiveBytes} bytes`,
    );
  }
  return extractSkillZipBytes(new Uint8Array(await file.arrayBuffer()));
}

export async function zipSkillPackageInputs(file: Blob): Promise<SkillPackageInput[]> {
  return (await extractSkillZip(file)).map(({ path, bytes }) => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return { path, file: new Blob([copy.buffer]) };
  });
}

export async function packageSourceFiles(inputs: SkillPackageInput[]): Promise<SkillPackageSourceFile[]> {
  if (!inputs.length || inputs.length > MAX_SKILL_FILES) {
    throw new Error(`Skill package must contain 1-${MAX_SKILL_FILES} files`);
  }
  const selected = inputs.map(({ file, path }) => ({ file, path: normalizeSkillPath(path) }));
  const entry = selected.find(({ path }) => path === 'SKILL.md')
    ?? selected.find(({ path }) => path.endsWith('/SKILL.md'));
  if (!entry) throw new Error('Skill package must contain SKILL.md');
  const root = entry.path.slice(0, -'SKILL.md'.length);
  const scoped = selected.filter(({ path }) => path.startsWith(root) && path.length > root.length);
  let totalSize = 0;
  const sourceFiles: SkillPackageSourceFile[] = [];
  for (const { file, path } of scoped) {
    totalSize += file.size;
    if (totalSize > MAX_SKILL_PACKAGE_BYTES) throw new Error('Skill package exceeds 100 MB');
    const bytes = new Uint8Array(await file.arrayBuffer());
    sourceFiles.push({ path: path.slice(root.length), contentBase64: bytesToBase64(bytes) });
  }
  return sourceFiles;
}
