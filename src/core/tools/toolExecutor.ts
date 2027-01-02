import { Capacitor } from '@capacitor/core';
import { builtinTavernHandbookName, db, isBuiltinTavernHandbook } from '../../db/database';
import {
  normalizeDisplaySubmissionAccess,
  normalizeDisplaySubmissionOptions,
  normalizePostSubmitBehavior,
  type DisplaySubmissionAccess,
  type PostSubmitBehavior,
} from '../displaySubmission';
import { createSession } from '../../store/store';
import type {
  ChatCompletionTool,
  ChatSession,
  GeneratedToolExecution,
  ToolExecutionResult,
  ToolRecord,
  ToolConfirmationRequest,
} from '../../types/models';
import {
  ALL_BUILTIN_TOOL_NAMES,
  BUILTIN_TOOL_NAMES,
  INSTALL_SKILL_TOOL_NAME,
  LOAD_SKILL_TOOL_NAME,
  PERFORMANCE_GUIDANCE_TOOL_NAME,
  UNINSTALL_SKILL_TOOL_NAME,
} from '../toolDefinitions';
import { unlockAchievement } from '../achievements';
import { generateImage } from '../imageGeneration';
import { buildGeneratedImagePath } from '../imageFilename';
import { AVATAR_STORAGE_SIZE, shrinkAvatarDataUrl } from '../avatarThumbnail';
import { translate } from '../i18n';
import { rollDice } from './builtinTools';
import {
  missingRuntimeCapabilities,
  resolveContributedTool,
  skillGrantedCapabilities,
} from '../skills/runtimeRegistry';
import { isShellToolRecord } from './toolSupport';
import {
  createSessionWorkspaceDir,
  executeGeneratedTool,
  normalizeWorkspaceDir,
  probeWorkspaceFile,
  readWorkspaceFileBase64,
  readWorkspaceFileText,
  truncateToolOutput,
  writeWorkspaceFileBase64For,
  writeWorkspaceFileTextFor,
} from './generatedToolExecutor';
import { normalizeToolImage, TOOL_IMAGE_LIMITS } from './toolImages';

// ============================================================
// 工具路由与确认门控 — 对应 ToolExecutionCoordinator.kt
// ============================================================

type ToolRoute = 'NATIVE' | 'STANDARD' | 'BLOCKED';

function routeFor(tool: ToolRecord | null, toolName: string): ToolRoute {
  if ([PERFORMANCE_GUIDANCE_TOOL_NAME, LOAD_SKILL_TOOL_NAME, INSTALL_SKILL_TOOL_NAME, UNINSTALL_SKILL_TOOL_NAME].includes(toolName)) return 'NATIVE';
  // 生成式工具（非内置）永远不可进入原生路由，即使重用内置名字
  if (tool && !tool.isBuiltIn) return 'STANDARD';
  if (tool && (BUILTIN_TOOL_NAMES as readonly string[]).includes(tool.name)) return 'NATIVE';
  return 'BLOCKED';
}

interface ToolExecutionContext {
  sessionId: number;
  /** 发起工具调用的 NPC。 */
  npcId: number | null;
  /** 当前任务链的 Skill 加载器；只有酒馆老板请求会提供。 */
  loadSkill?: (qualifiedName: string) => Promise<string>;
  /** Skill 安装检查与确认链路；只有酒馆老板请求会提供。 */
  installSkill?: (source: string, skill?: string) => Promise<string>;
  /** Skill 卸载检查与确认链路；只有酒馆老板请求会提供。 */
  uninstallSkill?: (name: string) => Promise<string>;
  /** 当前任务链已加载的 Skill，用于贡献 Tool 的生命周期隔离。 */
  loadedSkillNames?: ReadonlySet<string>;
  /** 本轮对话里端点已拒绝过工具图片输入时的原因；用于后续图片读取直接说明原因。 */
  toolImageRejectionReason?: string | null;
  /** 用户确认回调：返回 Promise<boolean> */
  requestConfirmation: (req: ToolConfirmationRequest) => Promise<boolean>;
}

/**
 * 执行一个工具调用（原生或生成式）。
 * 修改/删除类工具的统一确认入口在外层白名单（store.ts 回合循环）；
 * shell 类工具的确认在执行过程中按需触发（沙箱服务判定）。
 */
export async function executeToolCall(
  toolName: string,
  argsJson: string,
  ctx: ToolExecutionContext
): Promise<ToolExecutionResult> {
  const syntheticNative = [PERFORMANCE_GUIDANCE_TOOL_NAME, LOAD_SKILL_TOOL_NAME, INSTALL_SKILL_TOOL_NAME, UNINSTALL_SKILL_TOOL_NAME].includes(toolName);
  const contributed = syntheticNative ? null : await resolveContributedTool(toolName, ctx.loadedSkillNames ?? new Set());
  const tool = syntheticNative || contributed ? null : await db.tools.where('name').equals(toolName).first();
  const toolRecord = tool ?? null;
  const route = contributed ? 'STANDARD' : routeFor(toolRecord, toolName);

  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(argsJson || '{}');
  } catch {
    return 'ERROR: Tool arguments are not valid JSON';
  }

  // 系统消息层：自动执行幻觉工具名（未知工具）
  if (route === 'BLOCKED') {
    return `ERROR: Tool '${toolName}' does not exist or is unavailable. Available tools: ${(await listToolNames()).join(', ')}`;
  }

  // 原生路由
  if (route === 'NATIVE') {
    return runNativeTool(toolName, args, ctx);
  }

  // Skill 贡献工具：执行前由 Runtime 再次强制校验实际能力，不信任 Manifest 与定义的一致性。
  if (contributed) {
    const missing = missingRuntimeCapabilities(contributed.execution, skillGrantedCapabilities(contributed.skill));
    if (missing.length) return `ERROR: Skill '${contributed.skill.qualifiedName}' lacks runtime capabilities: ${missing.join(', ')}`;
    const workspaceDir = await applySessionWorkspace(ctx.sessionId, ctx.npcId);
    return executeGeneratedTool(
      contributed.execution,
      args,
      ctx.requestConfirmation,
      workspaceDir,
      contributed.skill.installPath,
    );
  }

  // 生成式工具（STANDARD 路由）：不在当前会话启用检查由上层决定
  if (toolRecord && toolRecord.executionJson) {
    try {
      const execution = JSON.parse(toolRecord.executionJson) as GeneratedToolExecution;
      const workspaceDir = await applySessionWorkspace(ctx.sessionId, ctx.npcId);
      return await executeGeneratedTool(execution, args, ctx.requestConfirmation, workspaceDir);
    } catch (e) {
      return `ERROR: Invalid tool implementation: ${(e as Error).message}`;
    }
  }
  return `ERROR: Tool '${toolName}' has no implementation`;
}

/**
 * 把工具调用工作目录切到当前会话的沙箱目录。
 * 内置酒馆老板的 NPC 单人会话固定使用 public；其他会话使用专属目录。
 * 会话记录上的 workspaceDir 由创建会话时生成；
 * 旧会话没有该字段或数据库读取失败时，也回退到当前酒馆实例专属目录，避免意外扩大权限。
 */
export async function applySessionWorkspace(sessionId: number, npcId?: number | null): Promise<string> {
  let dir = createSessionWorkspaceDir(sessionId);
  try {
    const session = await db.sessions.get(sessionId);
    if (session?.mode === 'NPC' && session.associatedId != null) {
      const effectiveNpcId = npcId === undefined ? session.associatedId : npcId;
      if (effectiveNpcId === session.associatedId && (await db.npcs.get(effectiveNpcId))?.isBuiltIn) {
        return 'public';
      }
    }
    if (session && typeof (session as ChatSession).workspaceDir === 'string') {
      dir = (session as ChatSession).workspaceDir!;
    }
  } catch {
    dir = createSessionWorkspaceDir(sessionId);
  }
  return normalizeWorkspaceDir(dir) ?? createSessionWorkspaceDir(sessionId);
}

async function runNativeTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext
): Promise<ToolExecutionResult> {
  switch (toolName) {
    case PERFORMANCE_GUIDANCE_TOOL_NAME: {
      const session = await db.sessions.get(ctx.sessionId);
      return session?.performanceGuidance?.trim() || translate('tool.performanceGuidanceDefault');
    }
    case LOAD_SKILL_TOOL_NAME: {
      const name = String(args.name ?? '').trim();
      if (!name) return 'ERROR: Missing Skill name';
      if (!ctx.loadSkill) return 'ERROR: load_skill is unavailable for this character or task.';
      return ctx.loadSkill(name);
    }
    case INSTALL_SKILL_TOOL_NAME: {
      if (Object.keys(args).some((key) => key !== 'source' && key !== 'skill')) {
        return 'ERROR: install_skill accepts only source and optional skill.';
      }
      if (typeof args.source !== 'string') return 'ERROR: install_skill requires a GitHub source string.';
      const source = args.source.trim();
      if (!source || /\s/.test(source) || source.startsWith('-')) {
        return 'ERROR: install_skill source must not contain options, commands, or whitespace.';
      }
      if (args.skill !== undefined && typeof args.skill !== 'string') {
        return 'ERROR: install_skill skill must be a non-empty string.';
      }
      const skill = typeof args.skill === 'string' ? args.skill.trim() : undefined;
      if (args.skill !== undefined && (!skill || /\s/.test(skill) || skill.startsWith('-'))) {
        return 'ERROR: install_skill skill must be a non-empty Skill name without whitespace.';
      }
      if (!ctx.installSkill) return 'ERROR: install_skill is unavailable for this character or task.';
      return ctx.installSkill(source, skill);
    }
    case UNINSTALL_SKILL_TOOL_NAME: {
      if (Object.keys(args).some((key) => key !== 'name')) {
        return 'ERROR: uninstall_skill accepts only name.';
      }
      if (typeof args.name !== 'string' || !args.name.trim()) {
        return 'ERROR: uninstall_skill requires a Skill name.';
      }
      const name = args.name.trim();
      if (/\s/.test(name) || name.startsWith('-')) {
        return 'ERROR: uninstall_skill name must not contain options or whitespace.';
      }
      if (!ctx.uninstallSkill) return 'ERROR: uninstall_skill is unavailable for this character or task.';
      return ctx.uninstallSkill(name);
    }
    case 'roll_dice': {
      const expr = String(args.expression ?? '');
      if (!expr) return 'ERROR: Missing expression';
      return rollDice(expr);
    }
    case 'file_read':
      return await handleFileRead(args, ctx);
    case 'file_write':
      return await handleFileWrite(args, ctx);
    case 'file_edit':
      return await handleFileEdit(args, ctx);
    case 'run_shell_script':
      return await handleRunShellScript(args, ctx);

    case 'get_tavern_info':
      return await handleGetTavernInfo(args);
    case 'get_tool_info':
      return await handleGetToolRecordInfo(args);
    case 'get_character_info':
      return await handleGetCharacterInfo(args);
    case 'get_lorebook_info':
      return await handleGetLorebookInfo(args);

    case 'file_display':
      return await handleFileDisplay(args, ctx);
    case 'generate_image':
      return await handleGenerateImage(args, ctx);

    case 'create_tool':
      return await handleCreateToolRecord(args);
    // 修改/删除组的确认统一在外层白名单（store.ts 回合循环）收口，此处直接执行
    case 'update_tool':
      return await handleUpdateToolRecord(args);
    case 'delete_tool':
      return await handleDeleteToolRecord(args);

    case 'create_character':
      return await handleCreateCharacter(args, ctx);
    case 'update_character':
      return await handleUpdateCharacter(args, ctx);
    case 'delete_character':
      return await handleDeleteCharacter(args);

    case 'create_conversation':
      return await handleCreateConversation(args);
    case 'create_lorebook':
      return await handleCreateLorebook(args);
    case 'update_lorebook':
      return await handleUpdateLorebook(args);
    case 'delete_lorebook':
      return await handleDeleteLorebook(args);

    default:
      return `ERROR: Unknown tool ${toolName}`;
  }
}

// ============================================================
// 原生工具实现
// ============================================================

async function handleGetTavernInfo(args: Record<string, unknown>): Promise<string> {
  const fields = Array.isArray(args.fields) ? (args.fields as string[]) : [];
  if (fields.length === 0) return 'ERROR: At least one field is required';
  const out: Record<string, unknown> = {};

  if (fields.includes('characters')) {
    const npcs = await db.npcs.toArray();
    out.characters = npcs.map((n) => ({
      name: n.name,
      is_default: n.isBuiltIn,
    }));
  }
  if (fields.includes('lorebooks')) {
    const books = await db.worldBooks.toArray();
    out.lorebooks = books.map((b) => ({ name: b.name }));
  }
  if (fields.includes('tools')) {
    const tools = await db.tools.toArray();
    out.tools = tools.map((t) => {
      const parsed = safeJsonParse<ChatCompletionTool>(t.jsonContent);
      const exec = safeJsonParse<{ type?: string }>(t.executionJson);
      return {
        name: t.name,
        description: parsed?.function?.description ?? '',
        is_default: t.isBuiltIn,
        implementation_type: t.isBuiltIn ? 'native' : (exec?.type ?? 'unknown'),
      };
    });
  }
  if (fields.includes('career_stats')) {
    const stats = (await db.careerStats.get(1)) ?? { inputTokens: 0, outputTokens: 0, totalRounds: 0 };
    const sessionCount = await db.sessions.count();
    const npcStats = await db.careerNpcStats.toArray();
    const mostActive = npcStats.length
      ? npcStats.sort((a, b) => b.rounds - a.rounds)[0]
      : null;
    out.career_stats = {
      input_tokens: stats.inputTokens,
      output_tokens: stats.outputTokens,
      total_tokens: stats.inputTokens + stats.outputTokens,
      total_rounds: stats.totalRounds,
      session_count: sessionCount,
      average_rounds_per_session: sessionCount ? Math.round(stats.totalRounds / sessionCount * 10) / 10 : 0,
      most_active_npc: mostActive?.npcName ?? null,
      most_active_npc_rounds: mostActive?.rounds ?? 0,
    };
  }
  return JSON.stringify(out, null, 2);
}

async function handleGetToolRecordInfo(args: Record<string, unknown>): Promise<string> {
  const name = String(args.name ?? '').trim();
  if (!name) return 'ERROR: Missing name';
  const tool = await db.tools.where('name').equals(name).first();
  if (!tool) return `ERROR: Tool ${name} does not exist`;

  const definition = safeJsonParse<ChatCompletionTool>(tool.jsonContent);
  if (!definition?.function) return `ERROR: Tool ${name} has an invalid definition`;

  const result: Record<string, unknown> = {
    name: tool.name,
    description: definition.function.description ?? '',
    parameters: definition.function.parameters,
    is_default: tool.isBuiltIn,
  };

  if (tool.isBuiltIn) {
    result.implementation_type = 'native';
  } else {
    const execution = safeJsonParse<GeneratedToolExecution>(tool.executionJson);
    if (!execution) return `ERROR: Tool ${name} has an invalid implementation`;
    result.implementation_type = execution.type;
    result.execution = execution;
  }

  return JSON.stringify(result, null, 2);
}

async function handleGetCharacterInfo(args: Record<string, unknown>): Promise<string> {
  const name = String(args.name ?? '').trim();
  if (!name) return 'ERROR: Missing name';
  const npc = await db.npcs.where('name').equals(name).first();
  if (!npc) return `ERROR: Character ${name} does not exist`;
  return JSON.stringify({
    name: npc.name,
    prompt: npc.prompt,
    greeting: npc.greeting,
    alternate_greetings: npc.alternateGreetings ?? [],
    is_default: npc.isBuiltIn,
    enabled_tools: npc.enabledToolNames,
  }, null, 2);
}

async function handleGetLorebookInfo(args: Record<string, unknown>): Promise<string> {
  const name = String(args.name ?? '').trim();
  if (!name) return 'ERROR: Missing name';
  const book = await db.worldBooks.where('name').equals(name).first();
  if (!book) return `ERROR: Lorebook ${name} does not exist`;
  return JSON.stringify({ name: book.name, content: book.content }, null, 2);
}

// ---------- file_display（弹窗展示工作区文件，只读） ----------

/**
 * 结果中携带的展示引用标记前缀。store 在落库工具结果时会解析它，
 * 把 JSON 部分写入消息的 displayRef 字段，并自动打开展示弹窗。
 * 对模型返回的仍是可读文本（不暴露内部标记）。
 */
const DISPLAY_REF_PREFIX = 'DISPLAY_REF: ';

interface DisplayPayload {
  path: string;
  kind: 'text' | 'html' | 'image' | 'unsupported';
  title?: string;
  submissionAccess: DisplaySubmissionAccess;
  postSubmitBehavior: PostSubmitBehavior;
}

/** 解析工具结果中的展示引用（无标记返回 null） */
export function parseDisplayRef(result: string): DisplayPayload | null {
  if (!result.startsWith(DISPLAY_REF_PREFIX)) return null;
  // DISPLAY_REF 是结果的第一行，JSON 后可能还有换行和摘要文本
  const firstLine = result.slice(DISPLAY_REF_PREFIX.length).split('\n')[0]!;
  try {
    const obj = JSON.parse(firstLine) as DisplayPayload;
    if (!obj || typeof obj.path !== 'string' || !['text', 'html', 'image', 'unsupported'].includes(obj.kind)) return null;
    const submissionAccess = normalizeDisplaySubmissionAccess(obj.kind, obj.submissionAccess);
    return {
      path: obj.path,
      kind: obj.kind,
      title: typeof obj.title === 'string' ? obj.title : undefined,
      submissionAccess,
      postSubmitBehavior: normalizePostSubmitBehavior(obj.kind, obj.postSubmitBehavior, submissionAccess),
    };
  } catch {
    return null;
  }
}

/** 读取本地沙箱工作区文件并生成展示结果 */
async function handleFileDisplay(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<string> {
  try {
    const workspaceDir = await applySessionWorkspace(ctx.sessionId, ctx.npcId);
    // 与 file_read 对齐：仅允许会话工作区内相对路径；public 软链只读
    const rawPath = String(args.path ?? '').replace(/\\/g, '/').trim();
    if (!rawPath) return 'ERROR: Invalid path';
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;

    // 从文件后缀推断展示方式
    const ext = /\.([A-Za-z0-9]+)$/.exec(rawPath);
    const extLower = ext ? ext[1].toLowerCase() : '';
    const kind: DisplayPayload['kind'] = /^(html?)$/i.test(extLower)
      ? 'html'
      : /^(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(extLower)
        ? 'image'
        : 'text';

    const content = await readWorkspaceFileText(rawPath, workspaceDir);
    if (content === null) {
      return `ERROR: File not found: ${rawPath}`;
    }
    const submissionOptions = normalizeDisplaySubmissionOptions(
      kind,
      args.allowMessageSubmission,
      args.postSubmitBehavior,
    );
    const payload: DisplayPayload = {
      path: rawPath,
      kind,
      title,
      ...submissionOptions,
    };
    // 第一行携带展示引用（store 解析并写入 displayRef / 自动弹窗）。
    // 不做内容摘要：完整内容在展示弹窗里，模型如需阅读应改用 file_read。
    return `${DISPLAY_REF_PREFIX}${JSON.stringify(payload)}\nOK: Displayed ${rawPath} in a popup (kind=${kind})`;
  } catch (e) {
    return `ERROR: ${(e as Error).message}`;
  }
}

const IMAGE_RESULT_PREFIX = 'IMAGE_RESULT: ';

export interface ImageResultPayload {
  path: string;
  name: string;
}

export function parseImageResult(result: string): ImageResultPayload | null {
  if (!result.startsWith(IMAGE_RESULT_PREFIX)) return null;
  const path = result.slice(IMAGE_RESULT_PREFIX.length).split('\n')[0]!.trim();
  if (!path || path.startsWith('/') || path.split('/').some((part) => part === '..')) return null;
  return { path, name: path.split('/').pop() || path };
}

async function handleGenerateImage(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<string> {
  const prompt = String(args.prompt ?? '').trim();
  const filename = String(args.filename ?? '').trim();
  const size = String(args.size ?? '1024*1024').trim();
  if (!prompt) return 'ERROR: Missing image prompt';
  const settings = await db.settings.get(1);
  const providerId = settings?.activeImageProviderId ?? null;
  const model = settings?.defaultImageModel?.trim() || '';
  if (providerId == null || !model) return 'ERROR: Image generation is not configured. Configure a default image provider in Settings.';
  const provider = await db.imageProviders.get(providerId);
  const isComfyUi = provider?.kind === 'comfyui' || provider?.kind === 'comfyui-cloud';
  const providerConfigured = isComfyUi
    ? Boolean(provider.workflow?.trim() && (provider.kind !== 'comfyui' || provider.baseUrl?.trim()) && (provider.kind !== 'comfyui-cloud' || provider.apiKey.trim()))
    : Boolean(provider?.apiKey.trim());
  if (!provider?.isEnabled || !providerConfigured) return 'ERROR: The configured image provider is disabled or unavailable.';
  try {
    const generated = await generateImage(providerId, prompt, model, size);
    const extension = generated.mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
    const workspaceDir = await applySessionWorkspace(ctx.sessionId, ctx.npcId);
    const name = buildGeneratedImagePath(filename, prompt, extension);
    const base64 = generated.dataUrl.slice(generated.dataUrl.indexOf(',') + 1);
    await writeWorkspaceFileBase64For(name, base64, workspaceDir);
    return `${IMAGE_RESULT_PREFIX}${name}\nOK: Image generated successfully. Path: ${name}`;
  } catch (error) {
    return `ERROR: Image generation failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

// ---------- file_read / file_write / run_shell_script（内置工具，复用生成式执行引擎的本地能力） ----------

async function handleFileRead(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  try {
    const workspaceDir = await applySessionWorkspace(ctx.sessionId, ctx.npcId);
    const path = String(args.path ?? '').replace(/\\/g, '/').trim();
    if (!path) return 'ERROR: Invalid path';
    const probe = await probeWorkspaceFile(path, workspaceDir);
    if (probe === null) {
      return `ERROR: File not found: ${path}`;
    }
    if (probe.kind === 'image') {
      if (ctx.toolImageRejectionReason) {
        return `ERROR: Image input is unavailable in this turn because the current model/endpoint rejected image content (${ctx.toolImageRejectionReason}). ${path} was not attached.`;
      }
      if (probe.size > TOOL_IMAGE_LIMITS.maxSourceBytes) {
        return `ERROR: Image is too large to read (${(probe.size / (1024 * 1024)).toFixed(1)} MB; limit ${TOOL_IMAGE_LIMITS.maxSourceBytes / (1024 * 1024)} MB)`;
      }
      const base64 = await readWorkspaceFileBase64(path, workspaceDir);
      if (base64 === null) {
        return `ERROR: File not found: ${path}`;
      }
      const image = await normalizeToolImage({ base64, path });
      return {
        text: `OK: Read image ${path} (${image.width}x${image.height}, ${image.mime}).`,
        images: [image],
      };
    }
    if (probe.kind === 'binary') {
      return `ERROR: ${path} is a binary file (${probe.mime}) and cannot be read as text. file_read supports text files and PNG, JPEG, WebP, or GIF images.`;
    }
    const content = await readWorkspaceFileText(path, workspaceDir);
    if (content === null) {
      return `ERROR: File not found: ${path}`;
    }
    return truncateToolOutput(content);
  } catch (e) {
    return `ERROR: ${(e as Error).message}`;
  }
}

async function handleFileWrite(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<string> {
  try {
    const workspaceDir = await applySessionWorkspace(ctx.sessionId, ctx.npcId);
    const path = String(args.path ?? '').replace(/\\/g, '/').trim();
    if (!path) return 'ERROR: Invalid path';
    return await writeWorkspaceFileTextFor(path, String(args.content ?? ''), workspaceDir, args.append === true);
  } catch (e) {
    return `ERROR: ${(e as Error).message}`;
  }
}

async function handleFileEdit(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<string> {
  const workspaceDir = await applySessionWorkspace(ctx.sessionId, ctx.npcId);
  try {
    const path = String(args.path ?? '').replace(/\\/g, '/').trim();
    const oldText = String(args.old_text ?? '');
    const newText = String(args.new_text ?? '');
    const expected = args.expected_replacements == null ? 1 : Number(args.expected_replacements);
    if (!path) return 'ERROR: Invalid path';
    if (!oldText) return 'ERROR: old_text must not be empty';
    if (!Number.isInteger(expected) || expected < 1 || expected > 100) {
      return 'ERROR: expected_replacements must be an integer from 1 to 100';
    }

    const content = await readWorkspaceFileText(path, workspaceDir);
    if (content === null) return `ERROR: File not found: ${path}`;
    const matches = content.split(oldText).length - 1;
    if (matches !== expected) {
      return `ERROR: ${path} was not modified: old_text matched ${matches} times; expected ${expected}`;
    }

    // 与 file_write 对齐：仅工作区内写入；public 软链写入直接拒绝
    await writeWorkspaceFileTextFor(
      path,
      content.split(oldText).join(newText),
      workspaceDir,
    );
    return `OK: Edited ${path}; replaced ${matches} occurrence(s)`;
  } catch (e) {
    return `ERROR: ${(e as Error).message}`;
  }
}

async function handleRunShellScript(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<string> {
  const workspaceDir = await applySessionWorkspace(ctx.sessionId, ctx.npcId);
  return executeGeneratedTool(
    { type: 'shell', script: String(args.script ?? '') },
    args,
    ctx.requestConfirmation,
    workspaceDir,
  );
}

// ---------- 工具 CRUD ----------

function validateToolRecordArgs(args: Record<string, unknown>): string | null {
  const name = String(args.name ?? '');
  if (!/^[a-z][a-z0-9_]{2,39}$/.test(name)) return 'Tool name must contain 3-40 lowercase letters, digits, or underscores and start with a letter';
  const desc = String(args.description ?? '');
  if (desc.length > 500) return 'Description exceeds 500 characters';
  const params = args.parameters as Record<string, unknown> | undefined;
  if (params && params.type !== 'object') return 'Parameters must use an object schema';
  return null;
}

async function createToolRecordRecord(name: string, description: string, parameters: Record<string, unknown>, execution: unknown): Promise<ToolRecord> {
  const tool: ChatCompletionTool = {
    type: 'function',
    function: { name, description, parameters: parameters ?? { type: 'object', properties: {} } },
  };
  return {
    name,
    jsonContent: JSON.stringify(tool),
    executionJson: execution ? JSON.stringify(execution) : null,
    isBuiltIn: false,
    origin: 'custom',
    createdAt: Date.now(),
    displayOrder: (await db.tools.count()) + 1,
  };
}

async function handleCreateToolRecord(args: Record<string, unknown>): Promise<string> {
  const err = validateToolRecordArgs(args);
  if (err) return `ERROR: ${err}`;
  const name = String(args.name);
  const exists = await db.tools.where('name').equals(name).first();
  if (exists) return `ERROR: Tool ${name} already exists`;
  const tool = await createToolRecordRecord(name, String(args.description ?? ''), (args.parameters as Record<string, unknown>) ?? {}, args.execution);
  await db.tools.add(tool);
  await unlockAchievement('explorer');
  return `OK: Created tool ${name}. Its tool is not enabled for any character by default; use update_character with enable_tools to enable it.`;
}

async function handleUpdateToolRecord(args: Record<string, unknown>): Promise<string> {
  const name = String(args.name ?? '');
  const tool = await db.tools.where('name').equals(name).first();
  if (!tool) return `ERROR: Tool ${name} does not exist`;
  if (tool.isBuiltIn) return `ERROR: Built-in tool ${name} is protected and cannot be modified`;
  const newName = args.new_name ? String(args.new_name) : tool.name;
  if (args.new_name && !/^[a-z][a-z0-9_]{2,39}$/.test(newName)) return 'ERROR: Invalid new tool name';
  if (args.new_name && (await db.tools.where('name').equals(newName).first())) return `ERROR: Tool ${newName} already exists`;

  const parsed = safeJsonParse<ChatCompletionTool>(tool.jsonContent);
  const updatedTool = {
    ...tool,
    name: newName,
    jsonContent: JSON.stringify({
      type: 'function',
      function: {
        name: newName,
        description: args.description != null ? String(args.description) : parsed?.function?.description ?? '',
        parameters: args.parameters ?? parsed?.function?.parameters ?? { type: 'object', properties: {} },
      },
    }),
    executionJson: args.execution ? JSON.stringify(args.execution) : tool.executionJson,
  };
  await db.tools.put(updatedTool);
  // 同步角色启用的工具名
  if (newName !== name) {
    const npcs = await db.npcs.toArray();
    for (const n of npcs) {
      if (n.enabledToolNames.includes(name)) {
        await db.npcs.update(n.id!, {
          enabledToolNames: n.enabledToolNames.map((t) => (t === name ? newName : t)),
        });
      }
    }
  }
  return `OK: Updated tool ${name}`;
}

async function handleDeleteToolRecord(args: Record<string, unknown>): Promise<string> {
  const name = String(args.name ?? '');
  const tool = await db.tools.where('name').equals(name).first();
  if (!tool) return `ERROR: Tool ${name} does not exist`;
  if (tool.isBuiltIn) return `ERROR: Built-in tool ${name} is protected and cannot be deleted`;
  await db.tools.delete(tool.id!);
  // 清理角色引用
  const npcs = await db.npcs.toArray();
  for (const n of npcs) {
    if (n.enabledToolNames.includes(name)) {
      await db.npcs.update(n.id!, { enabledToolNames: n.enabledToolNames.filter((t) => t !== name) });
    }
  }
  return `OK: Deleted tool ${name}`;
}

// ---------- 角色 CRUD ----------

const AVATAR_EXTENSIONS = new Set(['avif', 'bmp', 'jpeg', 'jpg', 'png', 'webp']);

function detectAvatarMime(base64: string): string | null {
  let bytes: Uint8Array;
  try {
    const binary = atob(base64.slice(0, 64));
    bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  const ascii = String.fromCharCode(...bytes);
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp';
  if (ascii.slice(4, 12) === 'ftypavif' || ascii.slice(4, 12) === 'ftypavis') return 'image/avif';
  return null;
}

async function loadWorkspaceAvatar(pathValue: unknown, ctx: ToolExecutionContext): Promise<string> {
  const path = String(pathValue ?? '').replace(/\\/g, '/').trim();
  if (!path) throw new Error('avatar_path must be a workspace-relative image path');
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  if (!AVATAR_EXTENSIONS.has(extension)) throw new Error('Avatar must be PNG, JPEG, WebP, BMP, or AVIF');
  const workspaceDir = await applySessionWorkspace(ctx.sessionId, ctx.npcId);
  const base64 = await readWorkspaceFileBase64(path, workspaceDir);
  if (base64 === null) throw new Error(`Avatar file not found: ${path}`);
  const mimeType = detectAvatarMime(base64);
  if (!mimeType) throw new Error(`Avatar file is not a valid supported image: ${path}`);
  return (await shrinkAvatarDataUrl(`data:${mimeType};base64,${base64}`, AVATAR_STORAGE_SIZE))!;
}

async function handleCreateCharacter(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<string> {
  const name = String(args.name ?? '').trim();
  const greeting = String(args.greeting ?? '');
  const prompt = String(args.prompt ?? '');
  if (!name || !greeting || !prompt) return 'ERROR: name, greeting, and prompt are required';
  const exists = await db.npcs.where('name').equals(name).first();
  if (exists) return `ERROR: Character ${name} already exists`;
  const alternates = Array.isArray(args.alternate_greetings)
    ? (args.alternate_greetings as unknown[])
        .map((g) => String(g ?? '').trim())
        .filter((g, i, arr) => g && g !== greeting && arr.indexOf(g) === i)
        .slice(0, 20)
        .map((g) => g.slice(0, 1000))
    : [];
  let avatarDataUrl: string | null = null;
  if (args.avatar_path != null) {
    try {
      avatarDataUrl = await loadWorkspaceAvatar(args.avatar_path, ctx);
    } catch (e) {
      return `ERROR: ${(e as Error).message}`;
    }
  }
  await db.npcs.add({
    name,
    prompt,
    greeting,
    alternateGreetings: alternates,
    avatarColorOrdinal: Math.floor(Math.random() * 6),
    avatarDataUrl,
    enabledToolNames: [],
    isBuiltIn: false,
    createdAt: Date.now(),
  });
  await unlockAchievement('creator');
  return `OK: Created character ${name}`;
}

async function handleUpdateCharacter(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<string> {
  const name = String(args.name ?? '');
  const npc = await db.npcs.where('name').equals(name).first();
  if (!npc) return `ERROR: Character ${name} does not exist`;
  if (npc.isBuiltIn) {
    // 内置角色只有工具可调：名称、人设、开场白、头像都锁定为内置内容。
    const locked: string[] = [];
    if (args.new_name) locked.push('new_name');
    if (args.prompt != null) locked.push('prompt');
    if (args.greeting != null) locked.push('greeting');
    if (Array.isArray(args.alternate_greetings)) locked.push('alternate_greetings');
    if (Object.prototype.hasOwnProperty.call(args, 'avatar_path')) locked.push('avatar_path');
    if (locked.length > 0) {
      return `ERROR: Built-in character ${name} is read-only except for tools; cannot modify: ${locked.join(', ')}`;
    }
  }
  const updates: Partial<import('../../types/models').NpcCharacter> = {};
  if (args.new_name) {
    const n = String(args.new_name);
    if (await db.npcs.where('name').equals(n).first()) return `ERROR: Character ${n} already exists`;
    updates.name = n;
  }
  if (args.greeting != null) updates.greeting = String(args.greeting).slice(0, 1000);
  if (Array.isArray(args.alternate_greetings)) {
    updates.alternateGreetings = (args.alternate_greetings as unknown[])
      .map((g) => String(g ?? '').trim())
      .filter((g, i, arr) => g && g !== String(args.greeting ?? npc.greeting) && arr.indexOf(g) === i)
      .slice(0, 20)
      .map((g) => g.slice(0, 1000));
  }
  if (args.prompt != null) updates.prompt = String(args.prompt).slice(0, 4000);
  if (Object.prototype.hasOwnProperty.call(args, 'avatar_path')) {
    if (args.avatar_path == null) {
      updates.avatarDataUrl = null;
    } else {
      try {
        updates.avatarDataUrl = await loadWorkspaceAvatar(args.avatar_path, ctx);
      } catch (e) {
        return `ERROR: ${(e as Error).message}`;
      }
    }
  }
  let lockedBuiltinTools = false;
  if (Array.isArray(args.enable_tools) || Array.isArray(args.disable_tools)) {
    const allTools = new Set((await db.tools.toArray()).map((t) => t.name));
    const enabled = new Set(npc.enabledToolNames);
    if (Array.isArray(args.enable_tools)) {
      for (const s of args.enable_tools) {
        if (!allTools.has(s)) return `ERROR: Tool ${s} does not exist`;
        enabled.add(s);
      }
    }
    if (Array.isArray(args.disable_tools)) {
      for (const s of args.disable_tools) {
        if (npc.isBuiltIn && ALL_BUILTIN_TOOL_NAMES.includes(s)) {
          lockedBuiltinTools = true;
          continue;
        }
        enabled.delete(s);
      }
    }
    // 内置角色的内置工具恒为启用，只允许开关自定义工具。
    if (npc.isBuiltIn) for (const s of ALL_BUILTIN_TOOL_NAMES) enabled.add(s);
    updates.enabledToolNames = [...enabled];
  }
  if (Object.keys(updates).length > 0) await db.npcs.update(npc.id!, updates);
  return lockedBuiltinTools
    ? `OK: Updated character ${name} (built-in tools are always enabled)`
    : `OK: Updated character ${name}`;
}

async function handleDeleteCharacter(args: Record<string, unknown>): Promise<string> {
  const name = String(args.name ?? '');
  const npc = await db.npcs.where('name').equals(name).first();
  if (!npc) return `ERROR: Character ${name} does not exist`;
  if (npc.isBuiltIn) return `ERROR: Built-in character ${name} is protected and cannot be deleted`;
  await db.npcs.delete(npc.id!);
  // 清理会话关联（删除关联会话？App 中保留用户会话，仅解绑）
  const sessions = await db.sessions.where('associatedId').equals(npc.id!).toArray();
  for (const s of sessions) {
    await db.sessions.update(s.id!, { associatedId: null });
    await db.participants.where('[sessionId+participantId]').equals([s.id!, npc.id!]).delete();
  }
  return `OK: Deleted character ${name}`;
}

async function handleCreateConversation(args: Record<string, unknown>): Promise<string> {
  const rawParticipants = Array.isArray(args.participants)
    ? (args.participants as unknown[]).map((name) => String(name ?? '').trim()).filter(Boolean)
    : [];
  if (rawParticipants.length === 0) return 'ERROR: At least one participating character is required';
  if (new Set(rawParticipants).size !== rawParticipants.length) return 'ERROR: participants contains duplicate characters';

  const npcIds: number[] = [];
  const npcNameToId = new Map<string, number>();
  for (const name of rawParticipants) {
    const npc = await db.npcs.where('name').equals(name).first();
    if (!npc?.id) return `ERROR: Character ${name} does not exist`;
    npcIds.push(npc.id);
    npcNameToId.set(npc.name, npc.id);
  }

  let worldBookId: number | null = null;
  if (args.world_book != null) {
    const worldBookName = String(args.world_book).trim();
    if (worldBookName) {
      const worldBook = await db.worldBooks.where('name').equals(worldBookName).first();
      if (!worldBook?.id) return `ERROR: Lorebook ${worldBookName} does not exist`;
      worldBookId = worldBook.id;
    }
  }

  let userPersonaNpcId: number | null = null;
  if (args.user_persona != null) {
    const personaName = String(args.user_persona).trim();
    if (personaName) {
      const persona = await db.npcs.where('name').equals(personaName).first();
      if (!persona?.id) return `ERROR: User persona ${personaName} does not exist`;
      userPersonaNpcId = persona.id;
    }
  }

  const orderTokens = Array.isArray(args.speaking_order)
    ? (args.speaking_order as unknown[]).map((token) => String(token ?? '').trim()).filter(Boolean)
    : [];
  const playerAliases = new Set(['user', 'player', 'me', 'self', 'you', '用户', '用戶', '玩家']);
  const participantOrder: number[] = [];
  for (const token of orderTokens) {
    const normalized = token.toLowerCase();
    if (playerAliases.has(normalized)) {
      if (participantOrder.includes(-1)) return 'ERROR: Player appears more than once in the speaking order';
      participantOrder.push(-1);
      continue;
    }
    const npcId = npcNameToId.get(token);
    if (npcId == null) return `ERROR: Participant ${token} in the speaking order does not exist`;
    if (participantOrder.includes(npcId)) return `ERROR: Participant ${token} appears more than once in the speaking order`;
    participantOrder.push(npcId);
  }
  for (const participantId of [-1, ...npcIds]) {
    if (!participantOrder.includes(participantId)) participantOrder.push(participantId);
  }

  const mode = npcIds.length === 1 ? 'NPC' : 'GROUP';
  const sessionId = await createSession(mode, {
    associatedId: npcIds[0],
    npcIds,
    title: String(args.title ?? '').trim().slice(0, 60) || undefined,
    worldBookId,
    userPersonaNpcId,
    turnOrderMode: args.random_order === true ? 'RANDOM' : 'PRESET',
    mentionOnlyMode: args.mention_only_mode === true,
    participantOrder,
    enableGreeting: args.enable_greeting !== false,
  });
  return JSON.stringify({
    session_id: sessionId,
    mode,
    participant_count: npcIds.length + 1,
    random_order: args.random_order === true,
    mention_only_mode: args.mention_only_mode === true && mode === 'GROUP',
    greeting_enabled: args.enable_greeting !== false,
  }, null, 2);
}

// ---------- Lorebook CRUD ----------

async function handleCreateLorebook(args: Record<string, unknown>): Promise<string> {
  const name = String(args.name ?? '').trim();
  const content = String(args.content ?? '');
  if (!name || !content) return 'ERROR: name and content are required';
  if (await db.worldBooks.where('name').equals(name).first()) return `ERROR: Lorebook ${name} already exists`;
  await db.worldBooks.add({ name, content: content.slice(0, 10_000), imageUri: null, createdAt: Date.now() });
  await unlockAchievement('creator');
  return `OK: Created Lorebook ${name}`;
}

async function handleUpdateLorebook(args: Record<string, unknown>): Promise<string> {
  const name = String(args.name ?? '');
  const book = await db.worldBooks.where('name').equals(name).first();
  if (!book) return `ERROR: Lorebook ${name} does not exist`;
  if (isBuiltinTavernHandbook(book)) {
    return `ERROR: Built-in Lorebook ${book.name} is read-only and cannot be modified`;
  }
  const updates: Partial<import('../../types/models').WorldBook> = {};
  if (args.new_name) updates.name = String(args.new_name).slice(0, 60);
  if (args.content != null) updates.content = String(args.content).slice(0, 10_000);
  await db.worldBooks.update(book.id!, updates);
  return `OK: Updated Lorebook ${name}`;
}

async function handleDeleteLorebook(args: Record<string, unknown>): Promise<string> {
  const name = String(args.name ?? '');
  const book = await db.worldBooks.where('name').equals(name).first();
  if (!book) return `ERROR: Lorebook ${name} does not exist`;
  if (isBuiltinTavernHandbook(book)) return `ERROR: Built-in Lorebook ${builtinTavernHandbookName()} cannot be deleted`;
  await db.worldBooks.delete(book.id!);
  const sessions = await db.sessions.toArray();
  for (const s of sessions) {
    if (s.worldBookId === book.id) await db.sessions.update(s.id!, { worldBookId: null });
  }
  return `OK: Deleted Lorebook ${name}`;
}

// ---------- 工具列举 ----------

async function listToolNames(): Promise<string[]> {
  const tools = await db.tools.toArray();
  const contributed = await db.skillTools.where('source').equals('contributed').toArray();
  return [...tools.map((t) => t.name), ...contributed.map((binding) => binding.toolName)].sort();
}

/** 根据会话与当前发言人获取已启用的工具列表（NPC 会话取 associatedId，群聊取当前发言人 NPC） */
export async function getEnabledToolsForSession(
  sessionId: number,
  activeSpeakerParticipantId: number | null
): Promise<ChatCompletionTool[]> {
  const session = await db.sessions.get(sessionId);
  if (!session) return [];

  let npcId: number | null = session.associatedId;
  if (session.mode === 'GROUP' && activeSpeakerParticipantId != null) {
    const p = await db.participants
      .where('[sessionId+participantId]')
      .equals([sessionId, activeSpeakerParticipantId])
      .first();
    npcId = p?.npcId ?? null;
  }
  if (npcId == null) return [];
  const npc = await db.npcs.get(npcId);
  if (!npc) return [];

  const enabled = new Set(Array.isArray(npc.enabledToolNames) ? npc.enabledToolNames : []);
  if (enabled.size === 0) return [];

  const allTools = await db.tools.toArray();
  const isIos = Capacitor.getPlatform() === 'ios';
  const result: ChatCompletionTool[] = [];
  for (const t of allTools) {
    if (!enabled.has(t.name)) continue;
    // iOS 真机不允许 App 创建子进程：shell 型工具会在沙箱服务端被拒绝，
    // 从模型可用工具列表中移除，避免模型反复调用一个必然失败的工具。
    if (isIos && isShellToolRecord(t)) continue;
    const parsed = safeJsonParse(t.jsonContent) as ChatCompletionTool | null;
    if (parsed) result.push(parsed);
  }
  return result;
}

function safeJsonParse<T>(s: string | null | undefined): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}
