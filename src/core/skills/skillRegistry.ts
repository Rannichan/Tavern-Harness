import { persistenceRequest } from '../../db/database';
import type { SkillActivationMode, SkillRecord } from '../../types/models';

export interface SkillInspectionResponse {
  inspectionId: string;
  expiresAt: number;
  qualifiedName: string;
  metadata: {
    name: string;
    version: string;
    description: string;
    displayName?: string;
    activation: { mode: SkillActivationMode };
    permissions: string[];
    requires: { tools: string[] };
  };
  manifest: Record<string, unknown>;
  permissions: string[];
  requiredTools: string[];
  contributedTools: string[];
  files: Array<{ path: string; size: number; category: string }>;
  totalSize: number;
  integrityHash: string;
  warnings: string[];
  sourceUri: string | null;
  sourceRevision: string | null;
  sourceType: 'local' | 'git';
}

function request<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  return persistenceRequest<T>(`/skills/${path}`, body);
}

export async function inspectSkillPackageSource(
  files: Array<{ path: string; content: string }>,
): Promise<SkillInspectionResponse> {
  const payload = await request<{ inspection: SkillInspectionResponse }>('inspect', { source: { type: 'package', files } });
  return payload.inspection;
}

export async function inspectSkillMarkdownSource(content: string): Promise<SkillInspectionResponse> {
  const payload = await request<{ inspection: SkillInspectionResponse }>('inspect', { source: { type: 'markdown', content } });
  return payload.inspection;
}

export async function inspectGitHubSkillSource(source: string): Promise<SkillInspectionResponse> {
  const payload = await request<{ inspection: SkillInspectionResponse }>('inspect', { source: { type: 'github', source } });
  return payload.inspection;
}

export async function installInspectedSkill(inspection: Pick<SkillInspectionResponse, 'inspectionId' | 'integrityHash'>): Promise<SkillRecord> {
  const payload = await request<{ skill: SkillRecord }>('install', {
    inspectionId: inspection.inspectionId,
    integrityHash: inspection.integrityHash,
  });
  return payload.skill;
}

export async function listInstalledSkills(): Promise<SkillRecord[]> {
  return (await request<{ skills: SkillRecord[] }>('list')).skills;
}

export async function loadInstalledSkillContent(qualifiedName: string): Promise<{ skill: SkillRecord; content: string }> {
  return request<{ skill: SkillRecord; content: string }>('content', { qualifiedName });
}

export async function updateInstalledSkill(
  qualifiedName: string,
  changes: { enabled?: boolean; activationMode?: SkillActivationMode },
): Promise<SkillRecord> {
  return (await request<{ skill: SkillRecord }>('update', { qualifiedName, ...changes })).skill;
}

export async function uninstallSkill(qualifiedName: string): Promise<void> {
  await request('remove', { qualifiedName });
}
