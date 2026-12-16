import type { ToolRecord } from '../types/models';

export const TAVERN_HARNESS_TOOL_FORMAT = 'tavern-harness-tool';
export const LEGACY_TAVERN_HARNESS_SKILL_FORMAT = 'tavern-harness-skill';

export interface TavernHarnessToolRecordFile {
  format: typeof TAVERN_HARNESS_TOOL_FORMAT;
  version: number;
  appName: 'Tavern Harness';
  exportedAt: number;
  toolRecord: {
    name: string;
    jsonContent: string;
    executionJson: string | null;
  };
}

export function createTavernHarnessToolRecordFile(tool: ToolRecord): TavernHarnessToolRecordFile {
  return {
    format: TAVERN_HARNESS_TOOL_FORMAT,
    version: 1,
    appName: 'Tavern Harness',
    exportedAt: Date.now(),
    toolRecord: {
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

function normalizeToolRecord(value: unknown): Omit<ToolRecord, 'id'> | null {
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

export function parseToolRecordArchiveJson(raw: string): Omit<ToolRecord, 'id'> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error('不是合法的 JSON 文件');
  }
  const root = asRecord(json);
  if (!root) throw new Error('未找到工具数据');
  const isEnvelope = root.format === TAVERN_HARNESS_TOOL_FORMAT
    || root.format === LEGACY_TAVERN_HARNESS_SKILL_FORMAT;
  const candidate = isEnvelope
    ? asRecord(root.toolRecord) ?? asRecord(root.skill) ?? asRecord(root.tool)
    : asRecord(root.toolRecord) ?? asRecord(root.skill) ?? asRecord(root.tool) ?? root;
  const toolRecord = normalizeToolRecord(candidate);
  if (!toolRecord) throw new Error('未找到工具数据');
  return toolRecord;
}

export async function parseToolRecordFile(file: File): Promise<Omit<ToolRecord, 'id'>> {
  return parseToolRecordArchiveJson(await file.text());
}
