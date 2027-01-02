import { Capacitor } from '@capacitor/core';
import { db } from '../../db/database';
import type {
  ChatCompletionTool,
  GeneratedToolExecution,
  SkillRecord,
  SkillToolBinding,
} from '../../types/models';
import type { SkillCapability } from './skillTypes';

const CAPABILITIES = new Set<SkillCapability>([
  'workspace.read', 'workspace.write', 'workspace.display', 'shell.execute', 'network.public',
  'tavern.character.read', 'tavern.character.write', 'tavern.lorebook.read', 'tavern.lorebook.write',
  'tavern.session.create', 'image.generate',
]);

export interface ContributedToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execution: GeneratedToolExecution;
}

function safeJson<T>(value: string | null | undefined): T | null {
  if (!value) return null;
  try { return JSON.parse(value) as T; } catch { return null; }
}

export function skillToolCallableName(qualifiedName: string, localName: string): string {
  const namespace = qualifiedName.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36);
  const name = localName.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20);
  return `skill_${namespace}_${name}`.slice(0, 64);
}

export interface ToolRuntimeContext {
  grantedCapabilities: ReadonlySet<string>;
}

export interface ToolRuntime {
  kind: GeneratedToolExecution['type'];
  requiredCapabilities: readonly SkillCapability[];
  validate(definition: GeneratedToolExecution): boolean;
}

const RUNTIMES: Record<GeneratedToolExecution['type'], ToolRuntime> = {
  template: { kind: 'template', requiredCapabilities: [], validate: (definition) => typeof definition.template === 'string' },
  http_get: { kind: 'http_get', requiredCapabilities: ['network.public'], validate: (definition) => typeof definition.url === 'string' },
  javascript: { kind: 'javascript', requiredCapabilities: [], validate: (definition) => typeof definition.code === 'string' },
  shell: { kind: 'shell', requiredCapabilities: ['shell.execute'], validate: (definition) => typeof definition.script === 'string' },
};

export function runtimeFor(execution: GeneratedToolExecution): ToolRuntime | null {
  return RUNTIMES[execution.type] ?? null;
}

export function requiredCapabilitiesForExecution(execution: GeneratedToolExecution): SkillCapability[] {
  return [...(runtimeFor(execution)?.requiredCapabilities ?? [])];
}

export function missingRuntimeCapabilities(
  execution: GeneratedToolExecution,
  granted: ReadonlySet<string>,
): SkillCapability[] {
  return requiredCapabilitiesForExecution(execution).filter((capability) => !granted.has(capability));
}

export async function resolveContributedTool(
  callableName: string,
  loadedSkillNames: ReadonlySet<string>,
): Promise<{ skill: SkillRecord; binding: SkillToolBinding; definition: ChatCompletionTool; execution: GeneratedToolExecution } | null> {
  const binding = await db.skillTools.where('toolName').equals(callableName).first();
  if (!binding || binding.source !== 'contributed' || !binding.definitionJson || !binding.executionJson) return null;
  const skill = await db.skills.get(binding.skillId);
  if (!skill || skill.unavailableReason || !skill.enabled || skill.activationMode === 'disabled' || !loadedSkillNames.has(skill.qualifiedName)) return null;
  const definition = safeJson<ChatCompletionTool>(binding.definitionJson);
  const execution = safeJson<GeneratedToolExecution>(binding.executionJson);
  if (!definition?.function || !execution?.type) return null;
  const runtime = runtimeFor(execution);
  if (!runtime || !runtime.validate(execution)) return null;
  return { skill, binding, definition, execution };
}

export async function getLoadedSkillTools(loadedSkillNames: ReadonlySet<string>): Promise<ChatCompletionTool[]> {
  if (loadedSkillNames.size === 0) return [];
  const skills = (await db.skills.toArray()).filter((skill) => loadedSkillNames.has(skill.qualifiedName));
  const enabledIds = skills
    .filter((skill) => skill.id != null && !skill.unavailableReason && skill.enabled && skill.activationMode !== 'disabled')
    .map((skill) => skill.id!);
  if (enabledIds.length === 0) return [];
  const enabledIdSet = new Set(enabledIds);
  const bindings = (await db.skillTools.toArray()).filter((binding) => enabledIdSet.has(binding.skillId));
  const isIos = Capacitor.getPlatform() === 'ios';
  return bindings
    .filter((binding) => binding.source === 'contributed')
    // iOS 无法创建子进程，shell 型 Skill 工具不可用，不暴露给模型。
    .filter((binding) => !isIos || safeJson<GeneratedToolExecution>(binding.executionJson)?.type !== 'shell')
    .map((binding) => safeJson<ChatCompletionTool>(binding.definitionJson))
    .filter((definition): definition is ChatCompletionTool => Boolean(definition?.function));
}

export function skillGrantedCapabilities(skill: SkillRecord): Set<string> {
  const parsed = safeJson<unknown[]>(skill.permissionsJson);
  return new Set((parsed ?? []).filter((value): value is string => typeof value === 'string' && CAPABILITIES.has(value as SkillCapability)));
}
