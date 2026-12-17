import { SkillValidationError, type SkillManifest } from './skillTypes';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseSkillManifest(raw?: string): SkillManifest {
  if (raw == null || !raw.trim()) return { schemaVersion: 1, entry: 'SKILL.md' };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new SkillValidationError('INVALID_MANIFEST', 'manifest.json 不是合法 JSON');
  }
  const manifest = asRecord(value);
  if (!manifest) throw new SkillValidationError('INVALID_MANIFEST', 'manifest.json 必须是对象');
  if (manifest.schemaVersion !== 1) {
    throw new SkillValidationError('UNSUPPORTED_SCHEMA_VERSION', `不支持的 manifest schemaVersion：${String(manifest.schemaVersion)}`);
  }
  if (manifest.entry !== 'SKILL.md') throw new SkillValidationError('INVALID_ENTRY', 'manifest entry 必须是 SKILL.md');

  const contributes = asRecord(manifest.contributes);
  if (contributes?.tools != null && (!Array.isArray(contributes.tools) || contributes.tools.some((item) => typeof item !== 'string'))) {
    throw new SkillValidationError('INVALID_MANIFEST', 'contributes.tools 必须是字符串数组');
  }
  return manifest as SkillManifest;
}

export function contributedToolPaths(manifest: SkillManifest): string[] {
  const contributes = asRecord(manifest.contributes);
  return Array.isArray(contributes?.tools)
    ? [...new Set(contributes.tools.map((item) => String(item).trim()).filter(Boolean))]
    : [];
}
