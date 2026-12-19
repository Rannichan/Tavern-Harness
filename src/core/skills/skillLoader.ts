import type { SkillRecord } from '../../types/models';
import {
  MAX_LOADED_SKILLS_PER_TASK,
  MAX_SKILL_INSTRUCTION_CHARS,
  MAX_TASK_SKILL_INSTRUCTION_CHARS,
  wrapLoadedSkillContext,
} from './skillResolver';

export interface SkillTaskState {
  loaded: Map<string, number>;
  totalInstructionChars: number;
}

export function loadedSkillNames(state: SkillTaskState): Set<string> {
  return new Set(state.loaded.keys());
}

export interface SkillLoadResult {
  ok: boolean;
  output: string;
}

export function createSkillTaskState(): SkillTaskState {
  return { loaded: new Map(), totalInstructionChars: 0 };
}

export function loadSkillIntoTask(
  state: SkillTaskState,
  skill: SkillRecord,
  content: string,
  workspaceMounted = false,
): SkillLoadResult {
  if (skill.unavailableReason || !skill.enabled || skill.activationMode === 'disabled') {
    return { ok: false, output: `ERROR: Skill '${skill.qualifiedName}' is internally unavailable.` };
  }
  if (state.loaded.has(skill.qualifiedName)) {
    return { ok: false, output: `ERROR: Skill '${skill.qualifiedName}' is already loaded for this task.` };
  }
  if (state.loaded.size >= MAX_LOADED_SKILLS_PER_TASK) {
    return { ok: false, output: `ERROR: A task can load at most ${MAX_LOADED_SKILLS_PER_TASK} Skills.` };
  }
  if (content.length > MAX_SKILL_INSTRUCTION_CHARS) {
    return { ok: false, output: `ERROR: Skill '${skill.qualifiedName}' exceeds the ${MAX_SKILL_INSTRUCTION_CHARS}-character instruction limit.` };
  }
  if (state.totalInstructionChars + content.length > MAX_TASK_SKILL_INSTRUCTION_CHARS) {
    return { ok: false, output: `ERROR: Loaded Skill instructions exceed the ${MAX_TASK_SKILL_INSTRUCTION_CHARS}-character task limit.` };
  }
  state.loaded.set(skill.qualifiedName, content.length);
  state.totalInstructionChars += content.length;
  return { ok: true, output: wrapLoadedSkillContext(skill, content, workspaceMounted) };
}
