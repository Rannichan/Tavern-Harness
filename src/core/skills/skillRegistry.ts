import type { SkillActivationMode, SkillRecord } from '../../types/models';

interface SkillInspectionResponse {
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
}

async function request<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`/api-v3/skills/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json() as T & { ok?: boolean; message?: string };
  if (!response.ok || payload.ok === false) throw new Error(payload.message || `Skill service request failed (${response.status})`);
  return payload;
}

export async function inspectSkillMarkdownSource(content: string): Promise<SkillInspectionResponse> {
  const payload = await request<{ inspection: SkillInspectionResponse }>('inspect', { source: { type: 'markdown', content } });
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

export async function updateInstalledSkill(
  qualifiedName: string,
  changes: { enabled?: boolean; activationMode?: SkillActivationMode },
): Promise<SkillRecord> {
  return (await request<{ skill: SkillRecord }>('update', { qualifiedName, ...changes })).skill;
}

export async function uninstallSkill(qualifiedName: string): Promise<void> {
  await request('remove', { qualifiedName });
}
