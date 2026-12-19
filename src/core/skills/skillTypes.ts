export type SkillSourceType = 'builtin' | 'local' | 'archive' | 'git';
export type SkillActivationMode = 'auto' | 'manual' | 'disabled';
export type SkillTrustState = 'untrusted' | 'user-approved' | 'builtin';
export type SkillToolBindingSource = 'required' | 'contributed';

export type SkillCapability =
  | 'workspace.read'
  | 'workspace.write'
  | 'workspace.display'
  | 'shell.execute'
  | 'network.public'
  | 'tavern.character.read'
  | 'tavern.character.write'
  | 'tavern.lorebook.read'
  | 'tavern.lorebook.write'
  | 'tavern.session.create'
  | 'image.generate';

export const SKILL_CAPABILITIES: readonly SkillCapability[] = [
  'workspace.read',
  'workspace.write',
  'workspace.display',
  'shell.execute',
  'network.public',
  'tavern.character.read',
  'tavern.character.write',
  'tavern.lorebook.read',
  'tavern.lorebook.write',
  'tavern.session.create',
  'image.generate',
];

export interface SkillFrontMatter {
  name: string;
  version: string;
  description: string;
  displayName?: string;
  author?: string;
  license?: string;
  compatibility?: string;
  activation: { mode: SkillActivationMode };
  permissions: SkillCapability[];
  requires: { tools: string[] };
}

export interface SkillManifest {
  schemaVersion: 1;
  entry: 'SKILL.md';
  contributes?: { tools?: string[] };
  [key: string]: unknown;
}

export interface SkillContributedToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execution: {
    type: 'template' | 'http_get' | 'javascript' | 'shell';
    [key: string]: unknown;
  };
}

export interface SkillPackageFile {
  path: string;
  size: number;
  content?: string | Uint8Array;
  kind?: 'file' | 'symlink';
}

export interface SkillInspectionFile {
  path: string;
  size: number;
  category: 'entry' | 'manifest' | 'reference' | 'script' | 'tool' | 'asset' | 'unknown';
}

export interface SkillInspection {
  qualifiedName: string;
  metadata: SkillFrontMatter;
  manifest: SkillManifest;
  instructions: string;
  permissions: SkillCapability[];
  requiredTools: string[];
  contributedTools: string[];
  files: SkillInspectionFile[];
  totalSize: number;
  instructionChars: number;
  estimatedTokens: number;
  integrityHash: string;
  warnings: string[];
}

export interface SkillValidationLimits {
  maxArchiveBytes: number;
  maxExtractedBytes: number;
  maxFiles: number;
  maxTextFileBytes: number;
  maxSkillMarkdownBytes: number;
  maxDepth: number;
}

export const DEFAULT_SKILL_VALIDATION_LIMITS: SkillValidationLimits = {
  maxArchiveBytes: 20 * 1024 * 1024,
  maxExtractedBytes: 100 * 1024 * 1024,
  maxFiles: 1_000,
  maxTextFileBytes: 2 * 1024 * 1024,
  maxSkillMarkdownBytes: 200 * 1024,
  maxDepth: 12,
};

export type SkillValidationErrorCode =
  | 'INVALID_FRONT_MATTER'
  | 'MISSING_NAME'
  | 'INVALID_NAME'
  | 'MISSING_VERSION'
  | 'INVALID_VERSION'
  | 'MISSING_DESCRIPTION'
  | 'INVALID_ACTIVATION_MODE'
  | 'UNKNOWN_CAPABILITY'
  | 'INVALID_REQUIRED_TOOL'
  | 'INVALID_MANIFEST'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'INVALID_ENTRY'
  | 'MISSING_ENTRY'
  | 'DUPLICATE_ENTRY'
  | 'INVALID_PATH'
  | 'SYMLINK_NOT_ALLOWED'
  | 'TOO_MANY_FILES'
  | 'PACKAGE_TOO_LARGE'
  | 'FILE_TOO_LARGE'
  | 'SKILL_MARKDOWN_TOO_LARGE'
  | 'SKILL_INSTRUCTIONS_TOO_LARGE'
  | 'DIRECTORY_TOO_DEEP'
  | 'INVALID_TEXT_ENCODING';

export class SkillValidationError extends Error {
  constructor(
    readonly code: SkillValidationErrorCode,
    message: string,
    readonly path?: string,
  ) {
    super(message);
    this.name = 'SkillValidationError';
  }
}
