// ============================================================
// 知识库（Character Book）的「普通模式」辅助函数
// - 把 Character Book JSON 解析成友好的条目视图
// - 所有修改都保留未知字段与顶层参数，只更新用户实际改动的那一项
// ============================================================

export type CharacterBookRecord = Record<string, unknown>;

export type CharacterBookDocument =
  | { status: 'empty' }
  | { status: 'invalid'; line: number }
  | { status: 'unsupported' }
  | { status: 'ok'; book: CharacterBookRecord; entries: unknown[] };

export function isCharacterBookRecord(value: unknown): value is CharacterBookRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** JSON 语法错误所在行号（合法 JSON 或空文本返回 null）。 */
export function jsonErrorLine(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    JSON.parse(trimmed);
    return null;
  } catch (error) {
    const message = String(error);
    const lineAndColumn = /\(line (\d+) column \d+\)/i.exec(message);
    if (lineAndColumn) return Number(lineAndColumn[1]);
    const position = /position (\d+)/i.exec(message);
    if (position) return trimmed.slice(0, Number(position)).split('\n').length;
    // 部分 V8 版本在报错信息里不带上位置，只给出无法解析的 token；退而定位它最后一次出现的位置。
    const token = /Unexpected token '(.+?)'/i.exec(message);
    if (token) {
      const index = trimmed.lastIndexOf(token[1]);
      if (index >= 0) return trimmed.slice(0, index).split('\n').length;
    }
    if (/end of JSON input/i.test(message)) return trimmed.split('\n').length;
    return 1;
  }
}

/**
 * 解析知识库文本。
 * - empty：空文本
 * - invalid：JSON 语法错误（附行号，供专业模式修复）
 * - unsupported：能解析但不是 { entries: [...] } 结构
 * - ok：可逐条展示（entries 缺失按空数组处理，方便直接新增）
 */
export function parseCharacterBookDocument(value: string): CharacterBookDocument {
  const trimmed = value.trim();
  if (!trimmed) return { status: 'empty' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { status: 'invalid', line: jsonErrorLine(value) ?? 1 };
  }
  if (!isCharacterBookRecord(parsed)) return { status: 'unsupported' };
  const entries = parsed.entries;
  if (entries != null && !Array.isArray(entries)) return { status: 'unsupported' };
  return { status: 'ok', book: parsed, entries: Array.isArray(entries) ? entries : [] };
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 条目标题（与召回时展示的名称保持一致：name 优先，其次 comment）。 */
export function characterBookEntryTitle(entry: CharacterBookRecord, fallback = ''): string {
  const name = stringValue(entry.name).trim();
  if (name) return name;
  const comment = stringValue(entry.comment).trim();
  return comment || fallback;
}

/** 编辑标题时写入的字段：沿用运行时展示的优先级（name 优先，否则 comment）。 */
export function characterBookEntryTitleField(entry: CharacterBookRecord): 'name' | 'comment' {
  if (stringValue(entry.name).trim()) return 'name';
  if (stringValue(entry.comment).trim()) return 'comment';
  return 'name';
}

/** 把用户输入的关键词文本拆成数组；兼容英文逗号、中文逗号与换行。 */
export function splitKeywordText(text: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of text.split(/[,，\n\r]+/)) {
    const keyword = part.trim();
    if (!keyword || seen.has(keyword)) continue;
    seen.add(keyword);
    result.push(keyword);
  }
  return result;
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof value === 'string') return splitKeywordText(value);
  return [];
}

export function characterBookEntryKeywords(entry: CharacterBookRecord): string[] {
  return stringList(entry.keys ?? entry.key);
}

export function characterBookEntrySecondaryKeywords(entry: CharacterBookRecord): string[] {
  return stringList(entry.secondary_keys ?? entry.keysecondary);
}

/** 编辑主关键词时写入的字段（沿用条目已有的字段，避免丢数据）。 */
export function characterBookKeywordField(entry: CharacterBookRecord): 'keys' | 'key' {
  return entry.keys != null ? 'keys' : entry.key != null ? 'key' : 'keys';
}

/** 编辑次要关键词时写入的字段。 */
export function characterBookSecondaryKeywordField(entry: CharacterBookRecord): 'secondary_keys' | 'keysecondary' {
  return entry.secondary_keys != null ? 'secondary_keys' : entry.keysecondary != null ? 'keysecondary' : 'secondary_keys';
}

export function characterBookEntryEnabled(entry: CharacterBookRecord): boolean {
  // 与召回逻辑一致：只有显式 enabled === false 才算停用（缺省为启用）。
  return entry.enabled !== false;
}

export function characterBookEntryConstant(entry: CharacterBookRecord): boolean {
  return entry.constant === true;
}

export function characterBookEntrySelective(entry: CharacterBookRecord): boolean {
  return entry.selective === true;
}

export function characterBookEntryCaseSensitive(entry: CharacterBookRecord): boolean {
  return entry.case_sensitive === true;
}

export function characterBookEntrySelectiveLogic(entry: CharacterBookRecord): number {
  const logic = Number(entry.selective_logic ?? entry.selectiveLogic ?? 0);
  return Number.isFinite(logic) ? logic : 0;
}

export function characterBookEntrySelectiveLogicField(entry: CharacterBookRecord): 'selective_logic' | 'selectiveLogic' {
  return entry.selective_logic != null ? 'selective_logic' : entry.selectiveLogic != null ? 'selectiveLogic' : 'selective_logic';
}

export function characterBookEntryOrder(entry: CharacterBookRecord): number {
  const order = Number(entry.priority ?? entry.insertion_order ?? 0);
  return Number.isFinite(order) ? order : 0;
}

export function characterBookEntryOrderField(entry: CharacterBookRecord): 'priority' | 'insertion_order' {
  return entry.priority != null ? 'priority' : 'insertion_order';
}

/** 新条目的默认内容：默认启用，空关键词与空内容。 */
export function createCharacterBookEntry(entries: unknown[]): CharacterBookRecord {
  const records = entries.filter(isCharacterBookRecord);
  const numericIds = records
    .map((entry) => entry.id)
    .filter((id): id is number => typeof id === 'number' && Number.isFinite(id));
  const maxOrder = records.length
    ? Math.max(...records.map(characterBookEntryOrder))
    : -1;
  const entry: CharacterBookRecord = {
    keys: [],
    content: '',
    enabled: true,
    constant: false,
    insertion_order: maxOrder + 1,
  };
  if (numericIds.length > 0) entry.id = Math.max(...numericIds) + 1;
  return entry;
}

function writeEntries(book: CharacterBookRecord, entries: unknown[]): string {
  return JSON.stringify({ ...book, entries }, null, 2);
}

/**
 * 修改指定条目的字段。保留该条目的其余字段与知识库顶层参数；
 * 解析失败、下标越界或目标不是对象时返回 null。
 */
export function patchCharacterBookEntry(
  value: string,
  index: number,
  patch: CharacterBookRecord,
): string | null {
  const document = parseCharacterBookDocument(value);
  if (document.status !== 'ok') return null;
  const target = document.entries[index];
  if (!isCharacterBookRecord(target)) return null;
  const entries = document.entries.map((entry, i) => (
    i === index ? { ...target, ...patch } : entry
  ));
  return writeEntries(document.book, entries);
}

/** 批量设置所有（合法对象）条目的启用状态。 */
export function setCharacterBookEntriesEnabled(value: string, enabled: boolean): string | null {
  const document = parseCharacterBookDocument(value);
  if (document.status !== 'ok') return null;
  const entries = document.entries.map((entry) => (
    isCharacterBookRecord(entry) ? { ...entry, enabled } : entry
  ));
  return writeEntries(document.book, entries);
}

/** 在最前插入一条新条目（默认启用）；解析失败时返回 null。 */
export function prependCharacterBookEntry(value: string): string | null {
  const document = parseCharacterBookDocument(value);
  if (document.status === 'invalid' || document.status === 'unsupported') return null;
  if (document.status === 'empty') {
    return JSON.stringify({ entries: [createCharacterBookEntry([])] }, null, 2);
  }
  return writeEntries(document.book, [createCharacterBookEntry(document.entries), ...document.entries]);
}

/** 删除指定下标条目；保留其余条目与顶层参数。 */
export function removeCharacterBookEntry(value: string, index: number): string | null {
  const document = parseCharacterBookDocument(value);
  if (document.status !== 'ok') return null;
  if (index < 0 || index >= document.entries.length) return null;
  return writeEntries(document.book, document.entries.filter((_, i) => i !== index));
}
