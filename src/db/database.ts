import Dexie, { type Table } from 'dexie';
import type {
  ApiProvider,
  AppSettings,
  ImageProvider,
  VoiceProvider,
  AchievementUnlock,
  CareerNpcStat,
  CareerStatsTotal,
  ChatMessage,
  ChatParticipant,
  ChatSession,
  ContextCompression,
  ToolRecord,
  SkillRecord,
  SkillToolBinding,
  NpcCharacter,
  WorldBook,
} from '../types/models';
import { BUILTIN_TOOLS, ALL_BUILTIN_TOOL_NAMES } from '../core/toolDefinitions';
import { currentLanguage, translate } from '../core/i18n';
import { hasBrowserUiPreferences, saveBrowserUiPreferences } from '../core/browserPreferences';
import { randomId } from '../core/randomId';
import { DEFAULT_CHAT_FONT_SIZE } from '../theme/chatFont';
import BUILTIN_TAVERN_HANDBOOK_CONTENT from '../assets/tavern-handbook.md?raw';
import BUILTIN_MEMORY_TOOL from '../assets/memory-tool-plugin.json';

export class TavernDB extends Dexie {
  settings!: Table<AppSettings, number>;
  providers!: Table<ApiProvider, number>;
  voiceProviders!: Table<VoiceProvider, number>;
  imageProviders!: Table<ImageProvider, number>;
  npcs!: Table<NpcCharacter, number>;
  sessions!: Table<ChatSession, number>;
  participants!: Table<ChatParticipant, number>;
  messages!: Table<ChatMessage, number>;
  contextCompressions!: Table<ContextCompression, number>;
  tools!: Table<ToolRecord, number>;
  skills!: Table<SkillRecord, number>;
  skillTools!: Table<SkillToolBinding, number>;
  worldBooks!: Table<WorldBook, number>;
  careerStats!: Table<CareerStatsTotal, number>;
  careerNpcStats!: Table<CareerNpcStat, number>;
  achievementUnlocks!: Table<AchievementUnlock, number>;

  constructor() {
    super('tavern-harness');
    this.version(1).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn',
      sessions: '++id, mode, updatedAt, associatedId',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      workspaceFiles: 'path, updatedAt',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v2：sessions 增加 pinned 索引（置顶会话）；存量记录的 pinned 在打开后归一化
    this.version(2).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn',
      sessions: '++id, mode, updatedAt, associatedId, pinned',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      workspaceFiles: 'path, updatedAt',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v3：移除已退役的定时消息表 tasks（升级时 Dexie 自动 deleteObjectStore('tasks')，物理清理旧库残留）
    this.version(3).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn',
      sessions: '++id, mode, updatedAt, associatedId, pinned',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      workspaceFiles: 'path, updatedAt',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v4：sessions 增加 workspaceDir 索引（会话专属沙箱工作目录，以会话 id 为名）
    this.version(4).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      workspaceFiles: 'path, updatedAt',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v5：移除已由会话沙箱文件 API 取代的 workspaceFiles 表
    this.version(5).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v6：新增上下文压缩记录。
    this.version(6).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v7 已在本地运行，保留版本边界以避免 IndexedDB 降级导致 VersionError。
    this.version(7).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    this.version(8).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    this.version(9).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name, isBuiltIn',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    this.version(10).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn, isTavernKeeper',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name, isBuiltIn',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v11：sessions 增加仅 @ 模式设置（无需索引）。
    this.version(11).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn, isTavernKeeper',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name, isBuiltIn',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v12：NPC 支持可选 Character Book JSON（非索引字段）。
    this.version(12).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn, isTavernKeeper',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name, isBuiltIn',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v13：世界书支持可选 Character Book JSON 知识库（与角色卡字段标准一致，非索引字段）。
    this.version(13).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      npcs: '++id, name, isBuiltIn, isTavernKeeper',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name, isBuiltIn',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v14：新增生图服务供应商。
    this.version(14).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      voiceProviders: '++id, kind, isEnabled',
      imageProviders: '++id, kind, isEnabled',
      npcs: '++id, name, isBuiltIn, isTavernKeeper',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      worldBooks: '++id, name, isBuiltIn',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
    // v15：新增 Skills 索引与 Skill/Tool 绑定表。
    this.version(15).stores({
      settings: 'id',
      providers: '++id, name, isEnabled',
      voiceProviders: '++id, kind, isEnabled',
      imageProviders: '++id, kind, isEnabled',
      npcs: '++id, name, isBuiltIn, isTavernKeeper',
      sessions: '++id, mode, updatedAt, associatedId, pinned, workspaceDir',
      participants: '[sessionId+participantId], sessionId, participantId',
      messages: '++id, [sessionId+timestamp], sessionId, timestamp',
      contextCompressions: '++id, sessionId, endMessageId, createdAt',
      tools: '++id, name, isBuiltIn',
      skills: '++id, &qualifiedName, enabled, activationMode, sourceType',
      skillTools: '++id, skillId, toolName, [skillId+toolName]',
      worldBooks: '++id, name, isBuiltIn',
      careerStats: 'id',
      careerNpcStats: 'npcId',
      achievementUnlocks: '++id, achievementId, unlockedAt',
    });
  }

  /** 打开数据库后立即执行：把 pinned 字段归一化为 0/1（旧记录为 undefined） */
  normalizePinned(): Promise<void> {
    return db.transaction('rw', db.sessions, async () => {
      const sessions = await db.sessions.toArray();
      for (const s of sessions) {
        const v = (s as unknown as { pinned?: unknown }).pinned;
        const pinned = v ? 1 : 0;
        if ((s as unknown as { pinned?: unknown }).pinned !== pinned) {
          await db.sessions.update(s.id!, { pinned });
        }
      }
    });
  }
}

const COLLECTIONS = [
  'settings', 'uiState', 'providers', 'voiceProviders', 'imageProviders', 'npcs', 'sessions', 'participants', 'messages',
  'contextCompressions', 'tools', 'skills', 'skillTools', 'worldBooks', 'careerStats', 'careerNpcStats', 'achievementUnlocks',
] as const;

type UiStateRecord = { key: string; value: string };

type CollectionName = typeof COLLECTIONS[number];
type Row = Record<string, unknown>;

const legacyDb = new TavernDB();
const READ_ONLY_CONTROL_KEY = 'th-persistence-read-only';
const browserSessionStorage = typeof sessionStorage === 'undefined' ? null : sessionStorage;

function isControlReadOnly(): boolean {
  return browserSessionStorage?.getItem(READ_ONLY_CONTROL_KEY) === '1';
}

function markControlReadOnly(): void {
  browserSessionStorage?.setItem(READ_ONLY_CONTROL_KEY, '1');
}

function clearControlReadOnly(): void {
  browserSessionStorage?.removeItem(READ_ONLY_CONTROL_KEY);
}

const clientId = (() => {
  const key = 'th-persistence-client-id';
  const existing = browserSessionStorage?.getItem(key);
  if (existing) return existing;
  const created = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `non-browser-${randomId()}`;
  browserSessionStorage?.setItem(key, created);
  return created;
})();

let hasWriteLock = false;
let lockHeartbeat: number | null = null;

const PERSISTENCE_REQUEST_TIMEOUT_MS = 8_000;
const PERSISTENCE_RETRY_DELAY_MS = 250;
const DEFAULT_PERSISTENCE_ATTEMPTS = 2;
const STARTUP_PERSISTENCE_ATTEMPTS = 4;
const STORAGE_USAGE_TIMEOUT_MS = 30_000;
const STORAGE_CLEANUP_TIMEOUT_MS = 5 * 60_000;

export async function persistenceRequest<T>(
  path: string,
  body: Record<string, unknown> = {},
  maxAttempts = DEFAULT_PERSISTENCE_ATTEMPTS,
  timeoutMs = PERSISTENCE_REQUEST_TIMEOUT_MS,
): Promise<T> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(`/api-v3${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, clientId }),
        signal: controller.signal,
      });
    } catch (error) {
      if (attempt + 1 < maxAttempts) {
        await new Promise((resolve) => globalThis.setTimeout(resolve, PERSISTENCE_RETRY_DELAY_MS));
        continue;
      }
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new Error(`Persistence request ${path} timed out`);
      }
      throw new Error('Unable to reach the persistence service');
    } finally {
      globalThis.clearTimeout(timeout);
    }
    let payload: T & { ok?: boolean; message?: string };
    try {
      payload = await response.json() as T & { ok?: boolean; message?: string };
    } catch {
      throw new Error(`Persistence service returned an invalid response (${response.status})`);
    }
    const serviceRecovering = response.status === 502
      || (response.status === 503 && payload.message === 'Persistence server not running');
    if (serviceRecovering && attempt + 1 < maxAttempts) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, PERSISTENCE_RETRY_DELAY_MS));
      continue;
    }
    if (!response.ok || payload.ok === false) {
      if (response.status === 423) {
        hasWriteLock = false;
        markControlReadOnly();
      }
      throw new Error(`Persistence request ${path} failed: ${payload.message || `HTTP ${response.status}`}`);
    }
    return payload;
  }
  throw new Error(`Persistence request ${path} failed after retry`);
}

async function requireWriteLock(): Promise<void> {
  const result = await persistenceRequest<{ lock: { writable: boolean } }>('/lock/acquire');
  hasWriteLock = result.lock.writable;
  if (!hasWriteLock) throw new Error('This browser is read-only because another browser is editing Tavern Harness data');
  if (lockHeartbeat == null) {
    lockHeartbeat = window.setInterval(async () => {
      try {
        const state = await persistenceRequest<{ lock: { writable: boolean } }>('/lock/status');
        hasWriteLock = state.lock.writable;
      } catch {
        hasWriteLock = false;
      }
    }, 1_000);
  }
}

type StartupSnapshot = {
  lock: { writable: boolean; held: boolean };
  collections: {
    settings: Array<{ value: AppSettings }>;
    uiState: Array<{ value: UiStateRecord }>;
    providers: Array<{ value: ApiProvider }>;
    voiceProviders: Array<{ value: VoiceProvider }>;
    imageProviders: Array<{ value: ImageProvider }>;
    npcs: Array<{ value: NpcCharacter }>;
    sessions: Array<{ value: ChatSession }>;
    worldBooks: Array<{ value: WorldBook }>;
    tools: Array<{ value: ToolRecord }>;
    skills: Array<{ value: SkillRecord }>;
    skillTools: Array<{ value: SkillToolBinding }>;
    achievementUnlocks: Array<{ value: AchievementUnlock }>;
  };
};

export interface StorageUsage {
  totalBytes: number;
  rawLogBytes: number;
  otherBytes: number;
  rawLogCount: number;
  databaseBytes: number;
  filesBytes: number;
  measuredBytes: number;
}

export interface ClearRawLogsResult {
  clearedLogs: number;
  freedBytes: number;
  usage: StorageUsage;
}

export interface ReclaimStorageResult {
  freedBytes: number;
  usage: StorageUsage;
}

export async function getStorageUsage(): Promise<StorageUsage> {
  const result = await persistenceRequest<{ usage: StorageUsage }>(
    '/storage/usage',
    {},
    1,
    STORAGE_USAGE_TIMEOUT_MS,
  );
  return result.usage;
}

export async function clearRawLogs(): Promise<ClearRawLogsResult> {
  await requireWriteLock();
  return persistenceRequest<ClearRawLogsResult>(
    '/storage/clear-raw-logs',
    {},
    1,
    STORAGE_CLEANUP_TIMEOUT_MS,
  );
}

/** 只整理数据库、释放空闲页，不删除任何消息或原始日志。 */
export async function reclaimStorageSpace(): Promise<ReclaimStorageResult> {
  await requireWriteLock();
  return persistenceRequest<ReclaimStorageResult>(
    '/storage/vacuum',
    {},
    1,
    STORAGE_CLEANUP_TIMEOUT_MS,
  );
}

/** 一次请求取得首屏所需的轻量数据，避免逐表读取产生的串行 HTTP 往返。 */
export async function loadStartupSnapshot(): Promise<StartupSnapshot> {
  let snapshot: StartupSnapshot;
  try {
    snapshot = await persistenceRequest<StartupSnapshot>('/startup/snapshot', {}, STARTUP_PERSISTENCE_ATTEMPTS);
  } catch (error) {
    // 热更新期间旧服务进程可能还未注册快照路由。临时降级到旧的逐表读取，
    // 让页面可用；Vite 会在 persistence-server.mjs 变更后重启该进程。
    if (!(error instanceof Error) || !error.message.includes('Unknown persistence endpoint: /startup/snapshot')) throw error;
    await initDatabase();
    const readOnly = await isWriteLocked();
    const [settings, uiState, providers, voiceProviders, imageProviders, npcs, sessions, worldBooks, tools, skills, skillTools, achievementUnlocks] = await Promise.all([
      db.settings.toArray(),
      db.uiState.toArray(),
      db.providers.toArray(),
      db.voiceProviders.toArray(),
      db.imageProviders.toArray(),
      db.npcs.toArray(),
      db.sessions.toArray(),
      db.worldBooks.toArray(),
      db.tools.toArray(),
      db.skills.toArray(),
      db.skillTools.toArray(),
      db.achievementUnlocks.toArray(),
    ]);
    return {
      lock: { writable: !readOnly, held: readOnly || hasWriteLock },
      collections: {
        settings: settings.map((value) => ({ value })),
        uiState: uiState.map((value) => ({ value })),
        providers: providers.map((value) => ({ value })),
        voiceProviders: voiceProviders.map((value) => ({ value })),
        imageProviders: imageProviders.map((value) => ({ value })),
        npcs: npcs.map((value) => ({ value })),
        sessions: sessions.map((value) => ({ value })),
        worldBooks: worldBooks.map((value) => ({ value })),
        tools: tools.map((value) => ({ value })),
        skills: skills.map((value) => ({ value })),
        skillTools: skillTools.map((value) => ({ value })),
        achievementUnlocks: achievementUnlocks.map((value) => ({ value })),
      },
    };
  }
  hasWriteLock = snapshot.lock.writable;
  if (snapshot.lock.writable && lockHeartbeat == null) {
    lockHeartbeat = window.setInterval(async () => {
      try {
        const state = await persistenceRequest<{ lock: { writable: boolean } }>('/lock/status');
        hasWriteLock = state.lock.writable;
      } catch {
        hasWriteLock = false;
      }
    }, 1_000);
  }
  if (snapshot.lock.held && !snapshot.lock.writable) markControlReadOnly();
  return snapshot;
}

export async function isWriteLocked(): Promise<boolean> {
  if (isControlReadOnly()) return true;
  const result = await persistenceRequest<{ lock: { writable: boolean; held: boolean } }>('/lock/status');
  hasWriteLock = result.lock.writable;
  const readOnly = result.lock.held && !result.lock.writable;
  if (readOnly) markControlReadOnly();
  return readOnly;
}

export async function takeOverWriteLock(): Promise<void> {
  const result = await persistenceRequest<{ lock: { writable: boolean } }>('/lock/takeover');
  hasWriteLock = result.lock.writable;
  if (!hasWriteLock) throw new Error('Unable to take control of Tavern Harness');
  const verified = await persistenceRequest<{ lock: { writable: boolean } }>('/lock/status');
  hasWriteLock = verified.lock.writable;
  if (!hasWriteLock) throw new Error('Control transfer could not be verified');
  clearControlReadOnly();
  if (lockHeartbeat == null) {
    lockHeartbeat = window.setInterval(async () => {
      try {
        const state = await persistenceRequest<{ lock: { writable: boolean } }>('/lock/status');
        hasWriteLock = state.lock.writable;
      } catch {
        hasWriteLock = false;
      }
    }, 1_000);
  }
}

function primaryKey(collection: CollectionName, value: Row): string {
  if (collection === 'participants') return `${value.sessionId}:${value.participantId}`;
  if (collection === 'uiState') return String(value.key);
  if (collection === 'settings' || collection === 'careerStats') return '1';
  if (collection === 'careerNpcStats') return String(value.npcId);
  if (value.id == null) throw new Error(`Missing id for ${collection}`);
  return String(value.id);
}

class RemoteQuery<T extends object> {
  constructor(
    private readonly table: RemoteTable<T>,
    private readonly predicate: (value: T) => boolean = () => true,
    private readonly field?: string,
    private readonly fieldValue?: string | number | boolean,
  ) {}
  equals(value: unknown): RemoteQuery<T> {
    const fields = this.table.queryField === '[sessionId+participantId]'
      ? ['sessionId', 'participantId']
      : [this.table.queryField];
    const canQueryServer = fields.length === 1 && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean');
    return new RemoteQuery(this.table, (row) => {
      const actual = fields.length === 1 ? (row as Row)[fields[0]] : fields.map((field) => (row as Row)[field]);
      return this.predicate(row) && JSON.stringify(actual) === JSON.stringify(value);
    }, canQueryServer ? fields[0] : undefined, canQueryServer ? value : undefined);
  }
  filter(predicate: (value: T) => boolean): RemoteQuery<T> {
    return new RemoteQuery(this.table, (row) => this.predicate(row) && predicate(row), this.field, this.fieldValue);
  }
  async toArray(): Promise<T[]> {
    const rows = this.field && this.fieldValue !== undefined
      ? await this.table.toArrayByField(this.field, this.fieldValue)
      : await this.table.toArray();
    return rows.filter(this.predicate);
  }
  async first(): Promise<T | undefined> { return (await this.toArray())[0]; }
  async count(): Promise<number> { return (await this.toArray()).length; }
  async sortBy(field: string): Promise<T[]> { return (await this.toArray()).sort((a, b) => Number((a as Row)[field]) - Number((b as Row)[field])); }
  async delete(): Promise<void> { for (const value of await this.toArray()) await this.table.delete(this.table.keyFor(value)); }
}

class RemoteOrderedQuery<T extends object> {
  private start = 0;
  private end: number | undefined;
  constructor(private readonly table: RemoteTable<T>, private readonly field: string) {}
  offset(value: number): this { this.start = value; return this; }
  limit(value: number): this { this.end = this.start + value; return this; }
  async toArray(): Promise<T[]> {
    return (await this.table.toArray())
      .sort((a, b) => Number((a as Row)[this.field]) - Number((b as Row)[this.field]))
      .slice(this.start, this.end);
  }
}

/** 内置世界书只读：仅内置内容同步与旧数据迁移期间允许写入。 */
let builtinWorldBookWriteDepth = 0;

/** 内置角色只读（仅工具启用列表可调）：内部同步/迁移期间临时放行。 */
let builtinNpcWriteDepth = 0;

/** 在内部同步/迁移期间临时放行内置角色写入；其余所有路径一律拒绝。 */
async function withBuiltinNpcWritable<T>(work: () => Promise<T>): Promise<T> {
  builtinNpcWriteDepth += 1;
  try {
    return await work();
  } finally {
    builtinNpcWriteDepth -= 1;
  }
}

const BUILTIN_NPC_READ_ONLY = 'Built-in character is read-only';

/** 内置角色唯一可调的字段：装备/取消工具。 */
const BUILTIN_NPC_MUTABLE_FIELDS = new Set<string>(['enabledToolNames']);

function isBuiltinNpcRow(value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as { isBuiltIn?: unknown }).isBuiltIn === true;
}

function isSameFieldValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 逐字段比较两行的差异（缺失字段视为删除，与 undefined 区分）。 */
function changedFields(existing: Row, next: Row): string[] {
  const changed: string[] = [];
  for (const key of new Set([...Object.keys(existing), ...Object.keys(next)])) {
    const hadExisting = Object.prototype.hasOwnProperty.call(existing, key);
    const hasNext = Object.prototype.hasOwnProperty.call(next, key);
    if (hadExisting !== hasNext || !isSameFieldValue(existing[key], next[key])) changed.push(key);
  }
  return changed;
}

/** 在内部同步/迁移期间临时放行内置世界书写入；其余所有路径一律拒绝。 */
async function withBuiltinWorldBookWritable<T>(work: () => Promise<T>): Promise<T> {
  builtinWorldBookWriteDepth += 1;
  try {
    return await work();
  } finally {
    builtinWorldBookWriteDepth -= 1;
  }
}

const BUILTIN_WORLD_BOOK_READ_ONLY = 'Built-in Lorebook is read-only and cannot be modified';

function isBuiltinWorldBookRow(value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as { isBuiltIn?: unknown }).isBuiltIn === true;
}

class RemoteTable<T extends object> {
  queryField = '';
  constructor(private readonly collection: CollectionName) {}
  keyFor(value: T): string { return primaryKey(this.collection, value as Row); }
  /** 内置世界书只读：仅放行内部同步/迁移（builtinWorldBookWriteDepth > 0）期间的写入。 */
  private assertWorldBookValueWritable(value: unknown): void {
    if (this.collection !== 'worldBooks' || builtinWorldBookWriteDepth > 0) return;
    if (isBuiltinWorldBookRow(value)) throw new Error(BUILTIN_WORLD_BOOK_READ_ONLY);
  }
  /** 按主键校验：即使写入内容抹掉了 isBuiltIn 标记，也要拦住对内置世界书的改动。 */
  private async assertWorldBookKeyWritable(key: unknown): Promise<void> {
    if (this.collection !== 'worldBooks' || builtinWorldBookWriteDepth > 0) return;
    this.assertWorldBookValueWritable(await this.get(key));
  }
  /** 内置角色只读：仅放行 enabledToolNames（且内置工具恒为启用）；新增内置角色与删除同样拒绝。 */
  private assertNpcWritable(existing: unknown, next: unknown, action: 'write' | 'delete'): void {
    if (this.collection !== 'npcs' || builtinNpcWriteDepth > 0) return;
    if (!isBuiltinNpcRow(existing) && !isBuiltinNpcRow(next)) return;
    if (action === 'delete') throw new Error(`${BUILTIN_NPC_READ_ONLY} and cannot be deleted`);
    if (!isBuiltinNpcRow(existing)) throw new Error(`${BUILTIN_NPC_READ_ONLY}: creating a built-in character is not allowed`);
    const changed = changedFields(existing as Row, next as Row);
    const locked = changed.filter((field) => !BUILTIN_NPC_MUTABLE_FIELDS.has(field));
    if (locked.length > 0) throw new Error(`${BUILTIN_NPC_READ_ONLY}; locked fields: ${locked.join(', ')}`);
    if (!changed.includes('enabledToolNames')) return;
    // 内置工具对内置角色恒为启用：允许增删自定义工具，但不能停用任何内置工具。
    const nextNames = (next as { enabledToolNames?: unknown }).enabledToolNames;
    const names = new Set(Array.isArray(nextNames) ? nextNames : []);
    const missing = ALL_BUILTIN_TOOL_NAMES.filter((name) => !names.has(name));
    if (missing.length > 0) throw new Error(`${BUILTIN_NPC_READ_ONLY}: built-in tools cannot be disabled`);
  }
  async toArray(): Promise<T[]> {
    const result = await persistenceRequest<{ records: Array<{ value: T }> }>('/records/list', { collection: this.collection });
    return result.records.map((record) => record.value);
  }
  async toArrayByField(field: string, value: string | number | boolean): Promise<T[]> {
    const result = await persistenceRequest<{ records: Array<{ value: T }> }>('/records/list-by-field', {
      collection: this.collection,
      field,
      value,
    });
    return result.records.map((record) => record.value);
  }
  async get(key: unknown): Promise<T | undefined> {
    const result = await persistenceRequest<{ record: { value: T } | null }>('/records/get', { collection: this.collection, key: Array.isArray(key) ? key.join(':') : String(key) });
    return result.record?.value;
  }
  async getRawLog(key: number): Promise<Pick<ChatMessage, 'rawRequestBody' | 'rawResponseBody'> | null> {
    if (this.collection !== 'messages') throw new Error('Raw logs are only available for messages');
    const result = await persistenceRequest<{ rawLog: Pick<ChatMessage, 'rawRequestBody' | 'rawResponseBody'> | null }>('/records/message-raw-log', {
      collection: this.collection,
      key: String(key),
    });
    return result.rawLog;
  }
  async count(): Promise<number> { return (await this.toArray()).length; }
  async add(value: T): Promise<number> {
    this.assertWorldBookValueWritable(value);
    const existingKey = (value as { id?: unknown }).id;
    if (existingKey != null) {
      await this.assertWorldBookKeyWritable(existingKey);
      if (this.collection === 'npcs') this.assertNpcWritable(await this.get(existingKey), value, 'write');
    } else if (this.collection === 'npcs') {
      this.assertNpcWritable(undefined, value, 'write');
    }
    await requireWriteLock();
    const record = { ...value } as T & { id?: number };
    if (['providers', 'voiceProviders', 'imageProviders', 'npcs', 'sessions', 'messages', 'contextCompressions', 'tools', 'skills', 'skillTools', 'worldBooks', 'achievementUnlocks'].includes(this.collection) && record.id == null) {
      const result = await persistenceRequest<{ id: number }>('/records/allocate-id', { collection: this.collection });
      record.id = result.id;
    }
    await persistenceRequest('/records/put', { collection: this.collection, key: this.keyFor(record), value: record });
    return Number(record.id ?? 0);
  }
  async bulkAdd(values: T[]): Promise<void> { for (const value of values) await this.add(value); }
  async bulkPut(values: T[]): Promise<void> { for (const value of values) await this.put(value); }
  async bulkUpdate(updates: Array<{ key: unknown; changes: Partial<T> }>): Promise<void> {
    if (updates.length === 0) return;
    await requireWriteLock();
    if (this.collection === 'worldBooks') {
      for (const { key } of updates) await this.assertWorldBookKeyWritable(key);
    }
    if (this.collection === 'npcs') {
      for (const { key, changes } of updates) {
        const existing = await this.get(key);
        if (existing) this.assertNpcWritable(existing, { ...existing, ...changes }, 'write');
      }
    }
    await persistenceRequest('/records/bulk-update', {
      collection: this.collection,
      updates: updates.map(({ key, changes }) => ({
        key: Array.isArray(key) ? key.join(':') : String(key),
        changes,
      })),
    });
  }
  async put(value: T): Promise<number> { return this.add(value); }
  async update(key: unknown, changes: Partial<T>): Promise<number> {
    await requireWriteLock();
    const existing = await this.get(key);
    if (!existing) return 0;
    this.assertWorldBookValueWritable(existing);
    this.assertNpcWritable(existing, { ...existing, ...changes }, 'write');
    const value = { ...existing, ...changes } as T;
    await persistenceRequest('/records/put', { collection: this.collection, key: this.keyFor(value), value });
    return 1;
  }
  async delete(key: unknown): Promise<void> {
    await requireWriteLock();
    await this.assertWorldBookKeyWritable(key);
    if (this.collection === 'npcs') this.assertNpcWritable(await this.get(key), undefined, 'delete');
    await persistenceRequest('/records/delete', { collection: this.collection, key: Array.isArray(key) ? key.join(':') : String(key) });
  }
  async bulkDelete(keys: unknown[]): Promise<void> { for (const key of keys) await this.delete(key); }
  /** 清空整表（酒馆重置）不受只读保护限制，重置后会用内置内容重新初始化。 */
  async clear(): Promise<void> {
    await requireWriteLock();
    await persistenceRequest('/records/clear', { collection: this.collection });
  }
  where(field: string): RemoteQuery<T> { this.queryField = field; return new RemoteQuery(this); }
  filter(predicate: (value: T) => boolean): RemoteQuery<T> { return new RemoteQuery(this, predicate); }
  orderBy(field: string): RemoteOrderedQuery<T> { return new RemoteOrderedQuery(this, field); }
}

class RemoteTavernDB {
  settings = new RemoteTable<AppSettings>('settings');
  uiState = new RemoteTable<UiStateRecord>('uiState');
  providers = new RemoteTable<ApiProvider>('providers');
  voiceProviders = new RemoteTable<VoiceProvider>('voiceProviders');
  imageProviders = new RemoteTable<ImageProvider>('imageProviders');
  npcs = new RemoteTable<NpcCharacter>('npcs');
  sessions = new RemoteTable<ChatSession>('sessions');
  participants = new RemoteTable<ChatParticipant>('participants');
  messages = new RemoteTable<ChatMessage>('messages');
  contextCompressions = new RemoteTable<ContextCompression>('contextCompressions');
  tools = new RemoteTable<ToolRecord>('tools');
  skills = new RemoteTable<SkillRecord>('skills');
  skillTools = new RemoteTable<SkillToolBinding>('skillTools');
  worldBooks = new RemoteTable<WorldBook>('worldBooks');
  careerStats = new RemoteTable<CareerStatsTotal>('careerStats');
  careerNpcStats = new RemoteTable<CareerNpcStat>('careerNpcStats');
  achievementUnlocks = new RemoteTable<AchievementUnlock>('achievementUnlocks');
  async transaction<T>(
    _mode: string,
    _tableA: unknown,
    callback: () => Promise<T>,
  ): Promise<T>;
  async transaction<T>(
    _mode: string,
    _tableA: unknown,
    _tableB: unknown,
    callback: () => Promise<T>,
  ): Promise<T>;
  async transaction<T>(...args: unknown[]): Promise<T> {
    return (args.at(-1) as () => Promise<T>)();
  }
  async delete(): Promise<void> {
    for (const table of [this.settings, this.uiState, this.providers, this.voiceProviders, this.imageProviders, this.npcs, this.sessions, this.participants, this.messages, this.contextCompressions, this.tools, this.skills, this.skillTools, this.worldBooks, this.careerStats, this.careerNpcStats, this.achievementUnlocks]) await table.clear();
  }
  close(): void {
    if (lockHeartbeat != null && typeof window !== 'undefined') {
      window.clearInterval(lockHeartbeat);
      lockHeartbeat = null;
    }
  }
  async normalizePinned(): Promise<void> {
    for (const session of await this.sessions.toArray()) if (session.pinned !== 0 && session.pinned !== 1) await this.sessions.update(session.id!, { pinned: session.pinned ? 1 : 0 });
  }
}

export const db = new RemoteTavernDB();

export async function saveSharedUiState(key: string, value: string): Promise<void> {
  await db.uiState.put({ key, value });
}

async function importLegacyCollection<T extends object>(collection: CollectionName, rows: T[]): Promise<void> {
  const remote = db[collection] as unknown as RemoteTable<T>;
  if (await remote.count()) return;
  for (const row of rows) await remote.put(row);
}

async function importLegacyBrowserData(): Promise<void> {
  if (localStorage.getItem('th-server-persistence-imported') === '1') return;
  const serverIsEmpty = (await Promise.all(COLLECTIONS.map((collection) => (db[collection] as unknown as RemoteTable<object>).count())))
    .every((count) => count === 0);
  if (!serverIsEmpty) {
    localStorage.setItem('th-server-persistence-imported', '1');
    return;
  }
  const legacySettings = await legacyDb.settings.toArray();
  if (!hasBrowserUiPreferences() && legacySettings[0]) {
    saveBrowserUiPreferences({ language: legacySettings[0].language, themeMode: legacySettings[0].themeMode });
  }
  await importLegacyCollection('settings', legacySettings.map(({ language: _language, themeMode: _themeMode, ...settings }) => ({ ...settings, language: null, themeMode: 'system' })));
  await importLegacyCollection('providers', await legacyDb.providers.toArray());
  await withBuiltinNpcWritable(async () => {
    await importLegacyCollection('npcs', await legacyDb.npcs.toArray());
  });
  await importLegacyCollection('sessions', await legacyDb.sessions.toArray());
  await importLegacyCollection('participants', await legacyDb.participants.toArray());
  await importLegacyCollection('messages', await legacyDb.messages.toArray());
  await importLegacyCollection('contextCompressions', await legacyDb.contextCompressions.toArray());
  await importLegacyCollection('tools', await legacyDb.tools.toArray());
  await withBuiltinWorldBookWritable(async () => {
    await importLegacyCollection('worldBooks', await legacyDb.worldBooks.toArray());
  });
  await importLegacyCollection('careerStats', await legacyDb.careerStats.toArray());
  await importLegacyCollection('careerNpcStats', await legacyDb.careerNpcStats.toArray());
  await importLegacyCollection('achievementUnlocks', await legacyDb.achievementUnlocks.toArray());
  localStorage.setItem('th-server-persistence-imported', '1');
}

export { BUILTIN_TAVERN_HANDBOOK_CONTENT };

export function builtinTavernHandbookName(): string {
  return translate('builtinWorldbook.name');
}

export function isBuiltinTavernHandbook(book: Pick<WorldBook, 'name' | 'isBuiltIn'>): boolean {
  return book.isBuiltIn === true;
}

export function isTavernKeeper(npc: Pick<NpcCharacter, 'isTavernKeeper'>): boolean {
  return npc.isTavernKeeper === true;
}

/** 「生成参数」卡片的默认值；设置页重置按钮与首次初始化共用这一份来源。 */
export const DEFAULT_GENERATION_SETTINGS = {
  temperature: 1.0,
  topP: 0.95,
  maxTokens: 0,
  topK: 20,
  frequencyPenalty: 0,
  presencePenalty: 0,
  repetitionPenalty: 1,
  reasoningEffort: 'auto',
  contextCompressionThreshold: 'off',
} satisfies Partial<AppSettings>;

export const DEFAULT_SETTINGS: AppSettings = {
  id: 1,
  baseUrl: 'https://api.openai.com/v1/',
  apiKey: '',
  defaultModel: '',
  defaultProviderId: null,
  themeMode: 'system',
  themePalette: 'modern',
  atmosphereEffect: 'off',
  chatFont: 'songti',
  chatFontSize: DEFAULT_CHAT_FONT_SIZE,
  language: null,
  ...DEFAULT_GENERATION_SETTINGS,
  seed: -1,
  stop: '',
  isStreaming: true,
  isThinkingModeEnabled: true,
  isToolCallsEnabled: true,
  yoloMode: false,
  nsfwMode: false,
  autoVoiceEnabled: false,
  activeVoiceProviderId: null,
  activeVoiceId: null,
  activeImageProviderId: null,
  defaultImageModel: 'qwen-image-3.0-pro',
  statsResetTime: null,
};

const DEFAULT_STATS: CareerStatsTotal = {
  id: 1,
  inputTokens: 0,
  outputTokens: 0,
  totalRounds: 0,
};

/** 内置酒馆老板：默认启用所有内置工具（名称/人设/开场白随界面语言本地化） */
export const BUILTIN_NPC_AVATAR_URL = '/tavern-keeper-avatar.png';

const DEFAULT_NPC: NpcCharacter = {
  name: translate('builtinNpc.name'),
  prompt: translate('builtinNpc.prompt'),
  greeting: translate('builtinNpc.greeting'),
  avatarColorOrdinal: 3,
  avatarDataUrl: BUILTIN_NPC_AVATAR_URL,
  enabledToolNames: [...ALL_BUILTIN_TOOL_NAMES],
  isBuiltIn: true,
  isTavernKeeper: true,
  createdAt: Date.now(),
};

/** 数据库初始化：种子数据 + 迁移兼容 */
export async function initDatabase(): Promise<void> {
  let writable = true;
  try {
    await requireWriteLock();
  } catch {
    // A second browser is intentionally read-only. It can still load the
    // existing shared data; all mutating actions remain rejected server-side.
    writable = false;
  }
  if (!writable) return;
  await importLegacyBrowserData();
  const count = await db.settings.count();
  if (count === 0) {
    await db.settings.add(DEFAULT_SETTINGS);
  } else {
    const settings = await db.settings.get(1);
    if (settings && settings.contextCompressionThreshold === undefined) {
      await db.settings.update(1, { contextCompressionThreshold: 'off' });
    }
    if (settings && settings.yoloMode === undefined) {
      await db.settings.update(1, { yoloMode: false });
    }
    if (settings && settings.nsfwMode === undefined) {
      await db.settings.update(1, { nsfwMode: false });
    }
    if (settings && settings.activeImageProviderId === undefined) {
      await db.settings.update(1, { activeImageProviderId: null });
    }
    if (settings && settings.defaultImageModel === undefined) {
      await db.settings.update(1, { defaultImageModel: 'qwen-image-3.0-pro' });
    }
    if (settings && settings.atmosphereEffect === undefined) {
      await db.settings.update(1, { atmosphereEffect: 'off' });
    }
    if (settings && settings.chatFont === undefined) {
      await db.settings.update(1, { chatFont: 'songti' });
    }
    if (settings && settings.chatFontSize === undefined) {
      await db.settings.update(1, { chatFontSize: DEFAULT_CHAT_FONT_SIZE });
    }
    if (settings && (settings.language !== null || settings.themeMode !== 'system')) {
      await db.settings.update(1, { language: null, themeMode: 'system' });
    }
  }
  const statsCount = await db.careerStats.count();
  if (statsCount === 0) {
    await db.careerStats.add(DEFAULT_STATS);
  }
  const npcCount = await db.npcs.count();
  if (npcCount === 0) {
    await withBuiltinNpcWritable(() => db.npcs.add(DEFAULT_NPC));
  }

  // 为旧数据中的唯一内置角色补充酒馆老板标识；多个内置角色时不猜测其身份。
  const tavernKeeper = await db.npcs.filter(isTavernKeeper).first();
  if (tavernKeeper && !tavernKeeper.isBuiltIn) {
    await withBuiltinNpcWritable(() => db.npcs.update(tavernKeeper.id!, { isBuiltIn: true }));
  } else if (!tavernKeeper) {
    const builtinNpcs = await db.npcs.filter((n) => n.isBuiltIn).toArray();
    if (builtinNpcs.length === 1) {
      await withBuiltinNpcWritable(() => db.npcs.update(builtinNpcs[0].id!, { isTavernKeeper: true }));
    }
  }
  // 内置工具改名迁移：display_file → file_display（须在 seedBuiltinTools 之前，
  // 否则种子先写入 file_display、迁移再把旧 display_file 改同名，会产生重复记录）
  await migrateDisplayFileRename();
  await migrateBuiltinToolRenames();
  // 退役内置工具（web_search / manage_timer）已从默认工具列表移除：清理旧库残留
  await retireRemovedBuiltinTools();
  // 预载内置工具
  await seedBuiltinTools();
  // 首次初始化时提供可编辑、可删除的默认记忆工具。
  await seedDefaultMemoryTool();
  // 旧数据兼容：enabledToolNames 可能是 CSV 字符串
  await migrateLegacyFields();
  // 补全工具 origin 字段（旧记录：内置 → builtin，其余 → custom）
  await backfillToolOrigins();
  // 内置角色「酒馆老板」默认启用所有内置工具（老数据升级）
  await ensureBossDefaultTools();
  // 内置世界书始终存在，并在每次初始化时同步应用内置的最新内容。
  await localizeBuiltinTavernHandbook();
  // v2 升级：把存量会话的 pinned 归一化为 0/1
  await db.normalizePinned();
}

/**
 * 内置角色「酒馆老板」内容同步：名称/人设/开场白按当前语言写入内置文案，
 * 头像锁定为内置图标，知识库与备用开场白清空。调用时机：启动时与切换语言时。
 * 该角色除工具启用列表外的所有字段都在只读保护范围内，外部无法修改。
 */
export async function localizeBuiltinNpc(): Promise<void> {
  const boss = await db.npcs.filter(isTavernKeeper).first();
  if (!boss) return;

  const lang = currentLanguage();
  const tName = translate('builtinNpc.name');
  const tPrompt = translate('builtinNpc.prompt');
  const tGreeting = translate('builtinNpc.greeting');
  const isLegacyGreeting = (v: string) => {
    const s = v.trim();
    return (
      s === '你来啦！快坐下~' || s === '你來啦！快坐下~' || s === 'Welcome! Have a seat~'
    );
  };

  const updates: Partial<NpcCharacter> = {};
  if (boss.name !== tName) updates.name = tName;
  if ((boss.prompt ?? '') !== tPrompt) updates.prompt = tPrompt;
  if ((boss.greeting ?? '') !== tGreeting) updates.greeting = tGreeting;
  if (boss.avatarDataUrl !== BUILTIN_NPC_AVATAR_URL) updates.avatarDataUrl = BUILTIN_NPC_AVATAR_URL;
  if (boss.characterBook) updates.characterBook = undefined;
  if (boss.alternateGreetings?.length) updates.alternateGreetings = [];
  if (Object.keys(updates).length === 0) {
    localStorage.setItem(LOCALIZE_LANG_KEY, lang);
    return;
  }

  await withBuiltinNpcWritable(() => db.npcs.update(boss.id!, updates));
  if (updates.name == null && updates.greeting == null) {
    localStorage.setItem(LOCALIZE_LANG_KEY, lang);
    return;
  }

  // 名称/开场白变化时同步历史引用：仅请求与酒馆老板关联的记录，批量写入避免逐条往返。
  const [sessions, participants, messages] = await Promise.all([
    db.sessions.toArray(),
    db.participants.where('npcId').equals(boss.id!).toArray(),
    db.messages.where('speakerParticipantId').equals(boss.id!).toArray(),
  ]);
  await Promise.all([
    db.sessions.bulkUpdate(sessions.flatMap((session) => {
      const changes: Partial<ChatSession> = {};
      if (session.title === '酒馆老板' || session.title === '酒館老闆' || session.title === 'Tavern Keeper') {
        changes.title = tName;
      }
      if (session.lastMessage && isLegacyGreeting(session.lastMessage)) changes.lastMessage = tGreeting;
      return Object.keys(changes).length > 0 ? [{ key: session.id!, changes }] : [];
    })),
    db.participants.bulkUpdate(participants.flatMap((participant) => (
      participant.kind === 'NPC' &&
      (participant.displayName === '酒馆老板' || participant.displayName === '酒館老闆' || participant.displayName === 'Tavern Keeper')
        ? [{ key: [participant.sessionId, participant.participantId], changes: { displayName: tName } }]
        : []
    ))),
    db.messages.bulkUpdate(messages.flatMap((message) => (
      message.speakerName === '酒馆老板' || message.speakerName === '酒館老闆' || message.speakerName === 'Tavern Keeper'
        ? [{ key: message.id!, changes: { speakerName: tName } }]
        : []
    ))),
  ]);

  localStorage.setItem(LOCALIZE_LANG_KEY, lang);
}

/** 内置世界书：识别任意已知语言名称，避免升级或语言切换时创建重复条目。 */
export async function localizeBuiltinTavernHandbook(): Promise<void> {
  const book = await db.worldBooks.filter(isBuiltinTavernHandbook).first();
  const name = builtinTavernHandbookName();
  await withBuiltinWorldBookWritable(async () => {
    if (book) {
      await db.worldBooks.update(book.id!, {
        isBuiltIn: true,
        name,
        content: BUILTIN_TAVERN_HANDBOOK_CONTENT,
        characterBook: undefined,
      });
      return;
    }
    await db.worldBooks.add({
      name,
      content: BUILTIN_TAVERN_HANDBOOK_CONTENT,
      imageUri: null,
      isBuiltIn: true,
      createdAt: Date.now(),
    });
  });
}

/** 内置角色本地化标记：记录上次写入内置角色文本时使用的语言 */
const LOCALIZE_LANG_KEY = 'th-builtin-npc-lang';

/** 已退役的内置工具：从默认工具列表中移除后，旧库里的记录不再被 seed 覆盖同步。
 *  迁移时删除工具记录，并从 NPC 启用列表里剔除（历史消息中的工具调用保留原文，仅作展示）。 */
const RETIRED_BUILTIN_TOOL_NAMES = ['web_search', 'manage_timer', 'get_character_book_context', 'recall_memory'];

const RENAMED_BUILTIN_TOOLS: Record<string, string> = {
  get_tavern_status: 'get_tavern_info',
  create_world_book: 'create_lorebook',
  update_world_book: 'update_lorebook',
  delete_world_book: 'delete_lorebook',
  create_skill: 'create_tool',
  update_skill: 'update_tool',
  delete_skill: 'delete_tool',
  get_skill_info: 'get_tool_info',
  create_tool_plugin: 'create_tool',
  update_tool_plugin: 'update_tool',
  delete_tool_plugin: 'delete_tool',
  get_tool_plugin_info: 'get_tool_info',
};

async function migrateBuiltinToolRenames(): Promise<void> {
  for (const [oldName, newName] of Object.entries(RENAMED_BUILTIN_TOOLS)) {
    const oldTools = (await db.tools.where('name').equals(oldName).toArray()).filter((tool) => tool.isBuiltIn);
    const existingNew = await db.tools.where('name').equals(newName).first();
    for (const oldTool of oldTools) {
      if (existingNew) {
        await db.tools.delete(oldTool.id!);
        continue;
      }
      let jsonContent = oldTool.jsonContent;
      try {
        const parsed = JSON.parse(jsonContent) as { function?: { name?: string } };
        if (parsed.function?.name === oldName) {
          parsed.function.name = newName;
          jsonContent = JSON.stringify(parsed);
        }
      } catch {
        /* seedBuiltinTools will replace malformed built-in definitions */
      }
      await db.tools.update(oldTool.id!, { name: newName, jsonContent });
    }
  }

  const npcs = await db.npcs.toArray();
  for (const npc of npcs) {
    if (!Array.isArray(npc.enabledToolNames)) continue;
    const renamed = npc.enabledToolNames.map((name) => RENAMED_BUILTIN_TOOLS[name] ?? name);
    if (renamed.some((name, index) => name !== npc.enabledToolNames[index])) {
      await withBuiltinNpcWritable(() => db.npcs.update(npc.id!, { enabledToolNames: [...new Set(renamed)] }));
    }
  }

  const messages = await db.messages.toArray();
  for (const message of messages) {
    if (!message.toolCallsJson || !Object.keys(RENAMED_BUILTIN_TOOLS).some((name) => message.toolCallsJson.includes(`"${name}"`))) continue;
    try {
      const calls = JSON.parse(message.toolCallsJson) as Array<{ name?: string }>;
      let changed = false;
      for (const call of calls) {
        if (call?.name && RENAMED_BUILTIN_TOOLS[call.name]) {
          call.name = RENAMED_BUILTIN_TOOLS[call.name];
          changed = true;
        }
      }
      if (changed) await db.messages.update(message.id!, { toolCallsJson: JSON.stringify(calls) });
    } catch {
      /* Preserve malformed historical payloads unchanged. */
    }
  }
}

async function retireRemovedBuiltinTools(): Promise<void> {
  for (const name of RETIRED_BUILTIN_TOOL_NAMES) {
    // 删除内置工具记录（仅限 isBuiltIn 的内置记录，同名自定义工具不删）
    const existing = await db.tools.where('name').equals(name).toArray();
    for (const t of existing) {
      if (t.isBuiltIn) await db.tools.delete(t.id!);
    }
    // 从 NPC 启用列表剔除
    const npcs = await db.npcs.toArray();
    for (const n of npcs) {
      if (Array.isArray(n.enabledToolNames) && n.enabledToolNames.includes(name)) {
        await withBuiltinNpcWritable(() => db.npcs.update(n.id!, {
          enabledToolNames: n.enabledToolNames.filter((s) => s !== name),
        }));
      }
    }
  }
}

/** 内置工具（只读保护）第一次使用时写库，已存在的同步更新 schema */
async function seedBuiltinTools(): Promise<void> {
  const now = Date.now();
  for (const tool of BUILTIN_TOOLS) {
    const name = tool.function.name;
    const exists = await db.tools.where('name').equals(name).first();
    if (exists) {
      if (exists.isBuiltIn) {
        // 已存在的内置工具：同步最新定义
        await db.tools.update(exists.id!, { jsonContent: JSON.stringify(tool) });
      } else {
        // 同名自定义工具 → 升级为内置（新增内置工具覆盖旧自定义记录）
        await db.tools.update(exists.id!, {
          jsonContent: JSON.stringify(tool),
          executionJson: null,
          isBuiltIn: true,
          origin: 'builtin',
        });
      }
      continue;
    }
    await db.tools.add({
      name,
      jsonContent: JSON.stringify(tool),
      executionJson: null,
      isBuiltIn: true,
      origin: 'builtin',
      createdAt: now,
      displayOrder: await db.tools.count(),
    });
  }
}

/** 首次初始化时写入默认记忆工具；后续由用户自行编辑、删除或启用。 */
async function seedDefaultMemoryTool(): Promise<void> {
  if (await db.tools.where('name').equals(BUILTIN_MEMORY_TOOL.name).first()) return;
  await db.tools.add({
    name: BUILTIN_MEMORY_TOOL.name,
    jsonContent: JSON.stringify(BUILTIN_MEMORY_TOOL.tool),
    executionJson: JSON.stringify(BUILTIN_MEMORY_TOOL.execution),
    isBuiltIn: false,
    origin: 'custom',
    createdAt: Date.now(),
    displayOrder: await db.tools.count(),
  });
}

/**
 * 内置角色「酒馆老板」的内置工具恒为启用：每次初始化补齐缺失项（新增的内置工具也会自动装备），
 * 自定义工具的开关保持库中记录不变。
 */
async function ensureBossDefaultTools(): Promise<void> {
  const boss = await db.npcs.filter(isTavernKeeper).first();
  if (!boss) return;
  const enabled = new Set(Array.isArray(boss.enabledToolNames) ? boss.enabledToolNames : []);
  const before = enabled.size;
  for (const name of ALL_BUILTIN_TOOL_NAMES) enabled.add(name);
  if (enabled.size === before) return;
  await withBuiltinNpcWritable(() => db.npcs.update(boss.id!, { enabledToolNames: [...enabled] }));
}

async function migrateLegacyFields(): Promise<void> {
  const npcs = await db.npcs.toArray();
  for (const npc of npcs) {
    const v = npc as unknown as { enabledToolNames?: unknown };
    if (v.enabledToolNames != null && typeof v.enabledToolNames !== 'object') {
      await withBuiltinNpcWritable(() => db.npcs.update(npc.id!, {
        enabledToolNames: String(v.enabledToolNames).split(',').filter(Boolean),
      }));
    }
  }
}

/**
 * 补全历史工具的 origin 字段（origin 加入前创建的工具没有该字段）：
 * 内置工具 → 'builtin'；其余旧工具无法追溯来源，一律归为 'custom'。
 */
async function backfillToolOrigins(): Promise<void> {
  const tools = await db.tools.toArray();
  for (const t of tools) {
    if (t.origin) continue;
    await db.tools.update(t.id!, { origin: t.isBuiltIn ? 'builtin' : 'custom' });
  }
}

/**
 * 内置工具改名/去重迁移：display_file → file_display。
 * 处理两种历史遗留：
 * A. 旧内置 display_file 尚未改名 → 改名（若 file_display 已存在则直接删除旧记录）。
 * B. 库中已有重复的 file_display（改名迁移曾被中断/重复执行，或旧版与新代码
 *    各播种过一次）→ 保留一条（displayOrder 最小者），删除其余内置重复项。
 * 同时更新 npcs.enabledToolNames 与 messages.toolCallsJson 里的工具名引用，
 * 保证老数据升级后新名字下的路由/展示/回看全部生效。
 */
async function migrateDisplayFileRename(): Promise<void> {
  const OLD = 'display_file';
  const NEW = 'file_display';

  // A. display_file → file_display（幂等：绝不产生两条 file_display）
  const oldTool = await db.tools.where('name').equals(OLD).first();
  if (oldTool && oldTool.isBuiltIn) {
    const newTool = await db.tools.where('name').equals(NEW).first();
    if (newTool && newTool.isBuiltIn) {
      await db.tools.delete(oldTool.id!);
    } else {
      let jsonContent = oldTool.jsonContent;
      try {
        const parsed = JSON.parse(jsonContent) as { function?: { name?: string } };
        if (parsed?.function?.name === OLD) {
          parsed.function.name = NEW;
          jsonContent = JSON.stringify(parsed);
        }
      } catch {
        /* 保持原样，seedBuiltinTools 会重写 */
      }
      await db.tools.update(oldTool.id!, { name: NEW, jsonContent });
    }
  }

  // B. 已污染的库：多条内置 file_display → 保留 displayOrder 最小的一条，删除其余
  const newTools = await db.tools.where('name').equals(NEW).toArray();
  if (newTools.length > 1) {
    const builtins = newTools.filter((t) => t.isBuiltIn);
    const keep = [...builtins].sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))[0];
    for (const dup of builtins) {
      if (dup.id !== keep.id) await db.tools.delete(dup.id!);
    }
    // 非内置的重复项（用户自定义同名）不删，避免误删用户数据
  }

  // 2. NPC 启用的工具名
  const npcs = await db.npcs.toArray();
  for (const n of npcs) {
    if (Array.isArray(n.enabledToolNames) && n.enabledToolNames.includes(OLD)) {
      await withBuiltinNpcWritable(() => db.npcs.update(n.id!, {
        enabledToolNames: n.enabledToolNames.map((s) => (s === OLD ? NEW : s)),
      }));
    }
  }

  // 3. 历史消息中的工具调用名
  const messages = await db.messages.toArray();
  for (const m of messages) {
    if (!m.toolCallsJson || !m.toolCallsJson.includes(`"${OLD}"`)) continue;
    try {
      const calls = JSON.parse(m.toolCallsJson) as Array<{ name?: string }>;
      let changed = false;
      for (const c of calls) {
        if (c && c.name === OLD) {
          c.name = NEW;
          changed = true;
        }
      }
      if (changed) await db.messages.update(m.id!, { toolCallsJson: JSON.stringify(calls) });
    } catch {
      /* 坏 JSON 不处理 */
    }
  }
}
