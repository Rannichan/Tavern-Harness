import type {
  DisplaySubmissionAccess,
  PostSubmitBehavior,
} from '../core/displaySubmission';

// ============================================================
// 领域模型 — 与 MyAgent-Android 的 Room 实体一一对应
// ============================================================

export type SessionMode = 'STANDARD' | 'NPC' | 'GROUP';
export type ParticipantKind = 'PLAYER' | 'NPC';
export type TurnOrderMode = 'PRESET' | 'RANDOM';
export type Role = 'system' | 'user' | 'assistant' | 'tool';
export type ThemeModeId = 'system' | 'light' | 'dark';
export type ThemePaletteId = 'amber' | 'jade' | 'rose' | 'indigo' | 'modern';
export type AtmosphereEffectId = 'off' | 'snow';
export type ChatFontId = 'default' | 'songti' | 'kaiti' | 'fangsong';
export type ChatFontSize = 12 | 13 | 14 | 15 | 16 | 18 | 20;
export type ReasoningEffort = 'auto' | 'off' | 'low' | 'medium' | 'xhigh';
export type ContextCompressionThreshold = 'off' | number;
/** 界面语言：null = 跟随浏览器语言 */
export type AppLanguage = 'zh-CN' | 'zh-TW' | 'en' | null;

/**
 * 工具结果展示引用（file_display 等内置展示工具的回看锚点）。
 * 持久化在 ChatMessage.displayRef，供对话流里的「查看」按钮随时重开弹窗。
 */
export interface DisplayFileRef {
  /** 工作区相对路径（与 file_read / file_write 同一沙箱工作区） */
  path: string;
  /** 展示方式：text（按扩展名智能渲染）/ html / unsupported */
  kind: 'text' | 'html' | 'image' | 'unsupported';
  /** 展示标题（默认取文件名） */
  title?: string;
  /** 产生该展示的会话 id（回看时按其专属工作目录解析；null = 共享工作区） */
  sessionId?: number | null;
  /** 历史展示仅持久化窗口行为；重开时不会恢复一次性提交资格。 */
  postSubmitBehavior?: PostSubmitBehavior;
  /** 仅用于当前窗口实例，不应持久化为可恢复资格。 */
  submissionAccess?: DisplaySubmissionAccess;
  /** 当前窗口实例标识；历史记录重开时必须生成新标识。 */
  instanceId?: string;
  /** 提示附带的展示结果文本（工具结果的持久化，回看时无需重读文件） */
  cachedContent?: string;
}

export interface AppSettings {
  id: number;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  defaultProviderId: number | null;
  themeMode: ThemeModeId;
  themePalette: ThemePaletteId;
  /** 与任意主题配色叠加的氛围特效。 */
  atmosphereEffect: AtmosphereEffectId;
  /** 仅作用于会话气泡正文的中文字体。 */
  chatFont: ChatFontId;
  /** 仅作用于会话气泡正文的字号（px）。 */
  chatFontSize: ChatFontSize;
  /** 界面语言；null = 跟随浏览器语言 */
  language: AppLanguage;
  temperature: number;
  topP: number;
  maxTokens: number;
  topK: number;
  frequencyPenalty: number;
  presencePenalty: number;
  repetitionPenalty: number;
  reasoningEffort: ReasoningEffort;
  /** 'off' 或完整对话单元数（1–100）；每 N 个单元预压缩，再积累 N 个单元后生效。群聊按玩家发言批次计数。 */
  contextCompressionThreshold: ContextCompressionThreshold;
  seed: number;
  stop: string;
  isStreaming: boolean;
  isThinkingModeEnabled: boolean;
  isToolCallsEnabled: boolean;
  /** 自动批准工具执行确认（YOLO）；默认关闭。 */
  yoloMode: boolean;
  /** 为所有对话请求启用“演出指导”工具；默认关闭。 */
  nsfwMode: boolean;
  /** 新生成的助手回复自动朗读；默认关闭。 */
  autoVoiceEnabled: boolean;
  /** 当前启用的语音 Provider。 */
  activeVoiceProviderId: number | null;
  /** 当前旁白音色。 */
  activeVoiceId: VoiceId | null;
  /** 当前启用的生图 Provider。 */
  activeImageProviderId: number | null;
  /** 默认生图模型。 */
  defaultImageModel: string;
  statsResetTime: number | null;
}

export type VoiceProviderKind = 'deepseek' | 'bailian';
export type VoiceId = 'stella' | 'tide' | 'longanlingxin' | 'longanlufeng';
export type ImageProviderKind = 'bailian-token-plan' | 'comfyui' | 'comfyui-cloud';

export interface ImageProvider {
  id?: number;
  kind: ImageProviderKind;
  apiKey: string;
  baseUrl?: string;
  /** ComfyUI API Format workflow JSON. Supports {{prompt}}, {{width}}, {{height}}, and {{seed}} placeholders. */
  workflow?: string;
  /** Legacy Comfy UI model configuration. */
  models?: string[];
  checkpoint?: string;
  isEnabled: boolean;
  createdAt: number;
}

export interface VoiceProvider {
  id?: number;
  kind: VoiceProviderKind;
  apiKey: string;
  isEnabled: boolean;
  createdAt: number;
}

export interface ApiProvider {
  id?: number;
  name: string;
  baseUrl: string;
  apiKey: string;
  isEnabled: boolean;
  cachedModelsCsv: string;
  /** JSON object mapping API model IDs to user-facing aliases. */
  modelAliasesJson?: string;
  /** JSON array of model IDs enabled for use. Missing values keep legacy models enabled. */
  enabledModelIdsJson?: string;
  createdAt: number;
}

/** 可在对话模型选择器中选择的模型，模型 id 在不同 Provider 中可重复。 */
export interface ProviderModelOption {
  providerId: number;
  modelId: string;
  label: string;
}

export function enabledModelIds(provider: ApiProvider): Set<string> {
  const availableModels = provider.cachedModelsCsv.split(',').map((model) => model.trim()).filter(Boolean);
  if (!provider.enabledModelIdsJson) return new Set(availableModels);
  try {
    const modelIds: unknown = JSON.parse(provider.enabledModelIdsJson);
    if (!Array.isArray(modelIds)) return new Set(availableModels);
    return new Set(modelIds.filter((model): model is string => typeof model === 'string' && availableModels.includes(model)));
  } catch {
    return new Set(availableModels);
  }
}

export function modelAliases(provider: ApiProvider): Record<string, string> {
  try {
    const aliases: unknown = JSON.parse(provider.modelAliasesJson || '{}');
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return {};
    return Object.fromEntries(
      Object.entries(aliases).filter(([model, alias]) => model.trim() && typeof alias === 'string' && alias.trim()),
    );
  } catch {
    return {};
  }
}

export function displayModelName(providers: ApiProvider[], model: string, providerId?: number | null): string {
  const provider = providerId == null
    ? providers.find((candidate) => candidate.isEnabled && enabledModelIds(candidate).has(model))
    : providers.find((candidate) => candidate.id === providerId && candidate.isEnabled && enabledModelIds(candidate).has(model));
  return provider ? modelAliases(provider)[model]?.trim() || model : model;
}

export interface NpcCharacter {
  id?: number;
  name: string;
  prompt: string;
  greeting: string;
  /** 角色卡的原始 Character Book JSON。 */
  characterBook?: string;
  /** 额外开场白（创建对话时随机选用一个，含 greeting） */
  alternateGreetings?: string[];
  avatarColorOrdinal: number;
  avatarDataUrl?: string | null;
  enabledToolNames: string[]; // CSV in DB; array in memory
  isBuiltIn: boolean;
  /** 标识默认内置角色「酒馆老板」，与其他内置角色区分。 */
  isTavernKeeper?: boolean;
  createdAt: number;
}

export interface ChatSession {
  id?: number;
  title: string;
  mode: SessionMode;
  associatedId: number | null; // NPC id（NPC 模式）
  worldBookId: number | null;
  userPersonaNpcId: number | null;
  enableGreeting?: boolean;
  /** 群聊仅 @ 模式：玩家必须点名角色，角色未点名时自动把话题交还给玩家。 */
  mentionOnlyMode?: boolean;
  /** 本会话的演出指导文本；空值使用系统默认文本。 */
  performanceGuidance?: string;
  /** /nsfw 已触发，下一条普通用户消息需要注入演出指导。 */
  pendingPerformanceGuidance?: boolean;
  turnOrderMode: TurnOrderMode;
  /**
   * 会话专属沙箱工作目录名（含当前酒馆实例标识和会话 id）。
   * 该会话的所有工具调用（shell / file_read / file_write / 脚本执行等）
   * 都在这个独立目录下进行，会话和酒馆实例之间相互隔离。
   * 内置酒馆老板的 NPC 单人会话例外地固定使用 public；旧会话未设置时使用当前酒馆实例的专属目录。
   */
  workspaceDir?: string | null;
  turnQueueJson: string;
  /** 各循环的完整初始顺序历史（JSON 二维数组），用于群聊发言队列面板展示完整历史 */
  turnQueueHistoryJson: string;
  loopIndex: number;
  lastMessage: string;
  /** 最近完成请求的上下文总 Token；群聊中为最新轮次所有请求的最大值。 */
  contextTokens?: number | null;
  /** contextTokens 对应的群聊轮次；单人会话为 null。 */
  contextTokensLoopIndex?: number | null;
  /** 置顶标记：1 = 置顶（侧边栏会话列表置顶区），0 = 未置顶。默认 0（false） */
  pinned: number;
  updatedAt: number;
  createdAt: number;
}

export interface ChatParticipant {
  sessionId: number;
  participantId: number;
  kind: ParticipantKind;
  npcId: number | null;
  displayName: string;
  seatOrder: number;
}

export interface ToolCallRecord {
  id: string;
  name: string;
  argumentsJson: string;
  contentOffset: number;
}

export interface ChatAttachmentInfo {
  // 保存元信息，dataUrl 单独存字段（避免所有消息都过大）
  displayName: string;
}

/**
 * 工具读取的图片（当前 agent 回合内供模型查看）。
 * dataUrl 为归一化后的图片；会话回合结束时会被清空，只保留 UI 缩略图。
 */
export interface ToolImageAttachment {
  dataUrl: string;
  path: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  digest: string;
}

/** 工具执行结果：多数工具仍是纯文本，图片类工具可附带结构化图片。 */
export type ToolExecutionResult =
  | string
  | { text: string; images?: ToolImageAttachment[] };

export interface ChatMessage {
  id?: number;
  sessionId: number;
  role: Role;
  speakerParticipantId: number | null;
  speakerName: string | null;
  content: string;
  /** 会话初始化时写入的角色开场白；不支持重新生成。 */
  isOpeningGreeting?: boolean;
  /** 仅供界面显示与群聊转交的自动 @ 提示；不会进入模型上下文。 */
  displayHandoffMention?: string | null;
  /** 持久化用 JSON 字符串数组 */
  toolCallsJson: string;
  toolCallId: string | null;
  thinkingContent: string | null;
  /** 流式响应在生成后中断时为 true；正文可阅读，但工具调用不会执行或写入上下文。 */
  interrupted?: boolean;
  /** 群聊：该消息所属的循环序号（0 起）。用于对话与发言队列联动滚动 / 点击定位 */
  loopIndex: number | null;
  timestamp: number;
  latencyMs: number | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  tokensPerSec: number | null;
  modelUsed: string | null;
  /** dataUrl 或 URL 的附件列表 */
  attachments: string[];
  attachmentInfos: ChatAttachmentInfo[];
  /** 工具读取的图片，仅在当前 agent 回合内对模型可见；回合结束清空。 */
  toolImages?: ToolImageAttachment[];
  /**
   * 展示类工具（file_display）的结果锚点：JSON 字符串化的 DisplayFileRef。
   * 工具结果消息携带它，UI 据此渲染「查看」按钮并提供弹窗回看。
   */
  displayRef: string | null;
  rawRequestBody: string | null;
  rawResponseBody: string | null;
  /** 列表加载时仅标记原始日志可用；正文在用户打开日志时按需读取。 */
  rawLogAvailable?: boolean;
}

/** 保留原始消息的上下文压缩记录，仅用于构建后续 LLM 请求。 */
export interface ContextCompression {
  id?: number;
  sessionId: number;
  summary: string;
  endMessageId: number;
  endTimestamp: number;
  createdAt: number;
  /** 生成该记录时使用的压缩轮数；旧记录缺失时回退到当前设置。 */
  threshold?: number;
  /** 请求上下文压缩时发送给模型的原始请求体。 */
  rawRequestBody: string | null;
  /** 上下文压缩模型返回的原始响应体。 */
  rawResponseBody: string | null;
}

export interface CareerStatsTotal {
  id: number;
  inputTokens: number;
  outputTokens: number;
  totalRounds: number;
}

export interface CareerNpcStat {
  npcId: number;
  npcName: string;
  rounds: number;
}

/** 成就解锁记录 */
export interface AchievementUnlock {
  id?: number;
  achievementId: string;
  unlockedAt: number;
}

export interface ToolRecord {
  id?: number;
  name: string;
  jsonContent: string; // 标准 OpenAI tool JSON
  executionJson: string | null; // 工具所提供工具的声明式实现
  isBuiltIn: boolean;
  /** 来源：builtin 内置（读写受保护）/ custom 自定义（create_tool 创建）/ imported 导入（玩法导入） */
  origin?: 'builtin' | 'custom' | 'imported';
  createdAt: number;
  displayOrder: number;
}

export type SkillSourceType = 'builtin' | 'local' | 'standard';
export type SkillActivationMode = 'auto' | 'manual' | 'disabled';
export type SkillTrustState = 'untrusted' | 'user-approved' | 'builtin';

export interface SkillRecord {
  id?: number;
  qualifiedName: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  sourceType: SkillSourceType;
  installPath: string;
  manifestJson: string;
  permissionsJson: string;
  integrityHash: string;
  instructionChars?: number;
  estimatedTokens?: number;
  activationMode: SkillActivationMode;
  trustState: SkillTrustState;
  /** Set only by internal validation/runtime checks; users cannot toggle this state. */
  unavailableReason?: string | null;
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
}

export interface SkillToolBinding {
  id?: number;
  skillId: number;
  toolName: string;
  localName?: string;
  source: 'required' | 'contributed';
  definitionJson?: string | null;
  executionJson?: string | null;
}

export interface WorldBook {
  id?: number;
  name: string;
  content: string;
  /** 世界书的原始 Character Book JSON（与角色卡知识库字段标准完全一致）。 */
  characterBook?: string;
  imageUri: string | null;
  /** 内置世界书由应用维护，内容和名称均不可由用户修改。 */
  isBuiltIn?: boolean;
  createdAt: number;
}

// ---------- 网络层模型 ----------

export interface NetworkContentPart {
  type: 'text' | 'image_url' | 'video_url';
  text?: string;
  image_url?: { url: string };
  video_url?: { url: string };
}

export interface NetworkMessage {
  role: Role;
  content: string | NetworkContentPart[] | null;
  tool_calls?: NetworkToolCall[];
  tool_call_id?: string;
  /**
   * DeepSeek 思考模式要求回传 assistant 消息的 reasoning_content；
   * 历史消息没有原始思考内容时传空字符串即可满足协议校验。
   */
  reasoning_content?: string;
}

export interface NetworkToolFunction {
  name: string;
  arguments: string;
}

export interface NetworkToolCall {
  id: string;
  type: 'function';
  function: NetworkToolFunction;
}

export interface ChatCompletionTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatCompletionRequest {
  model: string;
  messages: NetworkMessage[];
  tools?: ChatCompletionTool[];
  tool_choice?: string | { type: 'function'; function: { name: string } };
  temperature: number;
  top_p?: number;
  max_tokens?: number;
  stream: boolean;
  stream_options?: { include_usage: boolean };
  enable_thinking?: boolean;
  /** DeepSeek 新版 OpenAI 兼容接口的思考开关。 */
  thinking?: { type: 'enabled' | 'disabled' };
  reasoning_effort?: string;
  chat_template_kwargs?: { enable_thinking: boolean; preserve_thinking: boolean };
  top_k?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  repetition_penalty?: number;
}

// ---------- 流式分块 ----------

export type ChatStreamChunk =
  | { type: 'raw'; line: string }
  | { type: 'content'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_call'; id: string; name: string; argJson: string }
  | { type: 'usage'; prompt: number; completion: number; total: number }
  | { type: 'error'; message: string }
  | { type: 'done' };

export interface ToolConfirmationRequest {
  sessionId: number;
  toolName: string;
  title: string;
  message: string;
  inlineCode?: string;
  argsJson: string;
  kind?: 'tool' | 'limit' | 'skill_install' | 'skill_uninstall';
}

export interface GeneratedToolExecution {
  type: 'template' | 'http_get' | 'javascript' | 'shell';
  // template
  template?: string;
  // http_get
  url?: string;
  // javascript
  code?: string;
  // shell
  script?: string;
  [k: string]: unknown;
}
