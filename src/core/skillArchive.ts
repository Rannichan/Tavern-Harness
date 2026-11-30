import type { McpTool } from '../types/models';

// ============================================================
// 技能卡分享 / 导入（Tavern Harness JSON）
// ============================================================
// 分享文件只保留技能定义本身，不含数据库 id / 内置标记；
// 导入时统一作为 imported 技能新建，名称冲突由 UI 弹窗要求改名。

export const TAVERN_HARNESS_SKILL_FORMAT = 'tavern-harness-skill';

export interface TavernHarnessSkillFile {
  format: typeof TAVERN_HARNESS_SKILL_FORMAT;
  version: number;
  appName: 'Tavern Harness';
  exportedAt: number;
  skill: {
    name: string;
    jsonContent: string;
    executionJson: string | null;
  };
}

/** 生成分享用的 Tavern Harness 技能卡 JSON（由 UI 再保存为文件）。 */
export function createTavernHarnessSkillFile(tool: McpTool): TavernHarnessSkillFile {
  return {
    format: TAVERN_HARNESS_SKILL_FORMAT,
    version: 1,
    appName: 'Tavern Harness',
    exportedAt: Date.now(),
    skill: {
      name: tool.name,
      jsonContent: tool.jsonContent,
      executionJson: tool.executionJson ?? null,
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeExecution(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() ? value : null;
  if (value && typeof value === 'object') return JSON.stringify(value);
  return null;
}

/**
 * 把「技能卡」归一化为可填入技能详情弹窗的草稿。
 * 支持 Tavern Harness 分享文件、OpenAI tool 定义与简写技能卡。
 */
function normalizeSkill(value: unknown): Omit<McpTool, 'id'> | null {
  const record = asRecord(value);
  if (!record) return null;

  const declaredName = stringValue(record.name).trim();
  let executionJson = normalizeExecution(record.executionJson);
  if (executionJson == null) executionJson = normalizeExecution(record.execution);

  let toolObject: Record<string, unknown> | null = null;
  const jsonContent = stringValue(record.jsonContent);
  if (jsonContent) {
    try {
      toolObject = asRecord(JSON.parse(jsonContent));
    } catch {
      return null;
    }
  } else if (record.type === 'function') {
    toolObject = record;
  } else if (asRecord(record.function)) {
    toolObject = { type: 'function', function: record.function };
  }

  if (!toolObject) {
    const description = stringValue(record.description);
    const parameters = asRecord(record.parameters);
    if (!declaredName && !description && !parameters) return null;
    toolObject = {
      type: 'function',
      function: {
        name: declaredName,
        description,
        parameters: parameters ?? { type: 'object', properties: {} },
      },
    };
  }

  const fn = asRecord(toolObject.function);
  if (!fn) return null;
  const name = stringValue(fn.name).trim() || declaredName;
  if (!name) return null;
  const description = stringValue(fn.description);
  const parameters = asRecord(fn.parameters) ?? { type: 'object', properties: {} };

  return {
    name,
    jsonContent: JSON.stringify({ type: 'function', function: { name, description, parameters } }, null, 2),
    executionJson,
    isBuiltIn: false,
    origin: 'imported',
    createdAt: Date.now(),
    displayOrder: 0,
  };
}

/** 解析技能卡 JSON（Tavern Harness 分享文件 / OpenAI tool 定义）。 */
export function parseSkillArchiveJson(raw: string): Omit<McpTool, 'id'> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error('不是合法的 JSON 文件');
  }
  const root = asRecord(json);
  if (!root) throw new Error('未找到技能数据');
  const candidate = root.format === TAVERN_HARNESS_SKILL_FORMAT
    ? asRecord(root.skill) ?? asRecord(root.tool)
    : asRecord(root.skill) ?? asRecord(root.tool) ?? root;
  const skill = normalizeSkill(candidate);
  if (!skill) throw new Error('未找到技能数据');
  return skill;
}

/** 读取技能卡文件并解析（不落库，由 UI 打开详情弹窗确认后导入）。 */
export async function parseSkillFile(file: File): Promise<Omit<McpTool, 'id'>> {
  return parseSkillArchiveJson(await file.text());
}
