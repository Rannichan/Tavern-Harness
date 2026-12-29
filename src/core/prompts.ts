import type {
  ChatParticipant,
  ChatSession,
  NetworkMessage,
  ToolImageAttachment,
} from '../types/models';
import { sanitizeHistoryContentForModel } from './openai';
import { translate } from './i18n';
import { selectLiveToolImages } from './tools/toolImages';
import {
  NEW_TOPIC_MARKER,
  PERFORMANCE_GUIDANCE_PENDING_MARKER,
  PERFORMANCE_GUIDANCE_TOOL_NAME,
} from './toolDefinitions';

// ============================================================
// 提示词组装 — 与 MainViewModel.buildNpcSystemPrompt 等一致
// ============================================================

export function buildNpcSystemPrompt(
  npcPrompt: string,
  worldBookContent?: string | null,
  userPersonaPrompt?: string | null
): string {
  return (
    npcPrompt +
    (worldBookContent ? `\n\n=== ${translate('prompt.worldBook')} ===\n${worldBookContent}` : '') +
    (userPersonaPrompt ? `\n\n=== ${translate('prompt.userInfo')} ===\n${userPersonaPrompt}` : '')
  );
}

export function buildGroupSystemPrompt(
  activeSpeakerName: string,
  activeNpcPrompt: string,
  worldBookContent?: string | null,
  userPersonaPrompt?: string | null,
  requestPayload?: {
    allSpeakerNames: string[];
    mentionOnlyMode?: boolean;
  }
): string {
  const others = (requestPayload?.allSpeakerNames ?? []).filter((n) => n !== activeSpeakerName);
  const playerName = 'User';

  return (
    `You are participating in a multi-character conversation. Reply only as ${activeSpeakerName}.\n` +
    `Never write dialogue for another participant.\n` +
    `Write only ${activeSpeakerName}'s message body. Do not begin your reply with a speaker label such as [${activeSpeakerName}], ${activeSpeakerName}:, or any other [name] prefix; the application already identifies the speaker.\n` +
    (others.length > 0
      ? `The other participants are: ${others.join(', ')}.\nThe user (a participant named "${playerName}") may speak at any moment — when they do, respond naturally as ${activeSpeakerName}.\n`
      : '') +
    `Messages prefixed with [${translate('prompt.roleTag')}] are utterances by that participant; messages prefixed with [${playerName}] are the user's.\n` +
    `When you need to direct the next speaker, you may use @${translate('prompt.roleTag')} in your reply to call on another participant.\n` +
    `\n=== ${activeSpeakerName} ===\n` +
    activeNpcPrompt +
    (worldBookContent ? `\n\n=== ${translate('prompt.worldBook')} ===\n${worldBookContent}` : '') +
    (userPersonaPrompt ? `\n\n=== ${translate('prompt.userInfo')} ===\n${userPersonaPrompt}` : '')
  );
}

export const STANDARD_SYSTEM_PROMPT = 'You are a helpful assistant.';

// ============================================================
// 历史消息 → 网络消息（GROUP 角色折叠 / 附件 / 思考清理）
// ============================================================

export function buildNetworkMessagesForSession(p: {
  messages: Array<{
    role: string;
    content: string;
    speakerParticipantId: number | null;
    speakerName: string | null;
    thinkingContent: string | null;
    toolCallsJson: string;
    toolCallId: string | null;
    attachments: string[];
    toolImages?: ToolImageAttachment[];
  }>;
  session: ChatSession | null;
  participants: ChatParticipant[];
  activeSpeakerParticipantId: number | null;
}): NetworkMessage[] {
  const { session, participants, activeSpeakerParticipantId } = p;
  const messages = trimMessagesForNewTopic(p.messages, session);
  const result: NetworkMessage[] = [];
  const participantMap = new Map(participants.map((pp) => [pp.participantId, pp]));
  const isGroup = session?.mode === 'GROUP';
  const omittedToolCallIds = new Set<string>();
  const declaredToolCallIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const toolCall of parseToolCalls(message.toolCallsJson)) {
      if (toolCall.function.name === PERFORMANCE_GUIDANCE_TOOL_NAME) omittedToolCallIds.add(toolCall.id);
      else declaredToolCallIds.add(toolCall.id);
    }
  }
  if (isGroup) {
    for (const m of messages) {
      if (m.role !== 'assistant' || m.speakerParticipantId === activeSpeakerParticipantId) continue;
      for (const toolCall of parseToolCalls(m.toolCallsJson)) omittedToolCallIds.add(toolCall.id);
    }
  }

  // 只在当前回合对模型可见的 tool 图片；跨回合的图片已由 store 清空。
  // 图片先按规则挑选（最近 N 张 / 像素预算），再决定哪些 tool 消息输出多模态内容。
  const toolImageEntries: Array<{ messageIndex: number; images: ToolImageAttachment[] }> = [];
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex]!;
    if (
      message.role === 'tool'
      && message.toolCallId != null
      && declaredToolCallIds.has(message.toolCallId)
      && !omittedToolCallIds.has(message.toolCallId)
      && message.toolImages?.length
    ) {
      toolImageEntries.push({ messageIndex, images: message.toolImages });
    }
  }
  const selectedToolImages = selectLiveToolImages(toolImageEntries.map((entry) => entry.images));
  const liveToolImagesByIndex = new Map<number, ToolImageAttachment[]>();
  toolImageEntries.forEach((entry, index) => {
    const images = selectedToolImages[index] ?? [];
    if (images.length > 0) liveToolImagesByIndex.set(entry.messageIndex, images);
  });

  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const m = messages[messageIndex]!;
    if (m.role === 'tool') {
      if (m.toolCallId == null || !declaredToolCallIds.has(m.toolCallId) || omittedToolCallIds.has(m.toolCallId)) continue;
      const text = sanitizeToolResultForModel(m.content);
      const images = liveToolImagesByIndex.get(messageIndex) ?? [];
      result.push({
        role: 'tool',
        content: images.length > 0
          ? [
              ...(text ? [{ type: 'text' as const, text }] : []),
              ...images.map((image) => ({
                type: 'image_url' as const,
                image_url: { url: image.dataUrl },
              })),
            ]
          : text,
        tool_call_id: m.toolCallId ?? undefined,
      });
      continue;
    }
    if (m.role === 'system') {
      if (m.content !== PERFORMANCE_GUIDANCE_PENDING_MARKER) {
        result.push({ role: 'system', content: m.content });
      }
      continue;
    }

    const speakerIsActive =
      m.speakerParticipantId != null && m.speakerParticipantId === activeSpeakerParticipantId;
    const toolCalls = parseToolCalls(m.toolCallsJson).filter(
      (toolCall) => toolCall.function.name !== PERFORMANCE_GUIDANCE_TOOL_NAME,
    );
    if (m.role === 'assistant' && toolCalls.length > 0) {
      if (!isGroup || speakerIsActive) {
        result.push({
          role: 'assistant',
          content: sanitizeHistoryContentForModel(m.content),
          tool_calls: toolCalls,
        });
      } else {
        const content = sanitizeHistoryContentForModel(m.content);
        if (content.length > 0) {
          const hasLeadingLabel = /^\[[^\]\r\n]+\]/.test(content);
          const speaker = m.speakerParticipantId != null ? participantMap.get(m.speakerParticipantId) : undefined;
          const label = speaker?.displayName ?? m.speakerName ?? '用户';
          result.push({ role: 'user', content: hasLeadingLabel ? content : `[${label}] ${content}` });
        }
      }
      continue;
    }

    if (isGroup) {
      if (m.role === 'assistant' && speakerIsActive) {
        result.push({
          role: 'assistant',
          content: sanitizeHistoryContentForModel(m.content),
        });
        continue;
      }
      const hasLeadingLabel = /^\[[^\]\r\n]+\]/.test(m.content);
      if (hasLeadingLabel) {
        result.push({ role: 'user', content: buildContentWithAttachments(m.content, m.attachments) });
        continue;
      }
      const isPlayer = m.role === 'user' && m.speakerParticipantId == null;
      // 折叠成 user 消息，前缀 [标签]
      const speaker = m.speakerParticipantId != null ? participantMap.get(m.speakerParticipantId) : undefined;
      const label = isPlayer || m.speakerParticipantId == null ? '用户' : (speaker?.displayName ?? m.speakerName ?? '用户');
      result.push({
        role: 'user',
        content: buildContentWithAttachments(m.content, m.attachments, `[${label}] `),
      });
      continue;
    }

    // 非群聊
    result.push({
      role: m.role as NetworkMessage['role'],
      content: buildContentWithAttachments(sanitizeHistoryContentForModel(m.content), m.attachments),
    });
  }

  return result;
}

function trimMessagesForNewTopic<T extends {
  role: string;
  content: string;
  speakerParticipantId: number | null;
  toolCallsJson: string;
}>(
  messages: T[],
  session: ChatSession | null
): T[] {
  let lastNewTopicIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'system' && messages[i].content === NEW_TOPIC_MARKER) {
      lastNewTopicIdx = i;
      break;
    }
  }
  if (lastNewTopicIdx < 0) return messages;

  const before = messages.slice(0, lastNewTopicIdx);
  const after = messages.slice(lastNewTopicIdx + 1);
  const keepSystems = before.filter((m) => m.role === 'system' && m.content !== NEW_TOPIC_MARKER);

  let keepGreeting: T | null = null;
  if (session?.mode === 'NPC' && session.associatedId != null) {
    const firstUserIdx = before.findIndex((m) => m.role === 'user');
    const greetingRange = firstUserIdx >= 0 ? before.slice(0, firstUserIdx) : before;
    keepGreeting =
      [...greetingRange]
        .reverse()
        .find(
          (m) =>
            m.role === 'assistant' &&
            m.speakerParticipantId === session.associatedId &&
            (!m.toolCallsJson || m.toolCallsJson === '[]')
        ) ?? null;
  }

  return [...keepSystems, ...(keepGreeting ? [keepGreeting] : []), ...after];
}

function sanitizeToolResultForModel(content: string): string {
  if (!content.startsWith('IMAGE_RESULT: ')) return content;
  return content.replace(/^IMAGE_RESULT: [^\n]*\n?/, '') || 'OK: Image generated and displayed to the user.';
}

/** 附件转 data URL content parts（base64 图片/视频） */
function buildContentWithAttachments(
  content: string,
  attachments: string[],
  textPrefix = '',
): string | NetworkMessage['content'] {
  const text = `${textPrefix}${content}`;
  if (!attachments || attachments.length === 0) {
    return text || null;
  }
  const parts: NonNullable<NetworkMessage['content']> = [];
  if (text) parts.push({ type: 'text', text });
  for (const url of attachments) {
    const isImage = /^data:image\//.test(url);
    parts.push({
      type: isImage ? 'image_url' : 'video_url',
      [isImage ? 'image_url' : 'video_url']: { url },
    });
  }
  return parts as NetworkMessage['content'];
}

function parseToolCalls(json: string): NonNullable<NetworkMessage['tool_calls']> {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return [];
    const result: NonNullable<NetworkMessage['tool_calls']> = [];
    for (const tc of arr) {
      if (!tc || typeof tc !== 'object') continue;
      // 已是标准网络格式（id/type/function）
      if (tc.id && tc.type === 'function' && tc.function && typeof tc.function === 'object') {
        const fn = tc.function as { name?: unknown; arguments?: unknown };
        result.push({
          id: String(tc.id),
          type: 'function',
          function: {
            name: String(fn.name ?? ''),
            arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
          },
        });
        continue;
      }
      // 内部 ToolCallRecord 格式（id/name/argumentsJson/contentOffset）
      if (tc.id && tc.name) {
        result.push({
          id: String(tc.id),
          type: 'function',
          function: {
            name: String(tc.name),
            arguments: typeof tc.argumentsJson === 'string' ? tc.argumentsJson : JSON.stringify(tc.argumentsJson ?? {}),
          },
        });
      }
    }
    return result;
  } catch {
    return [];
  }
}
