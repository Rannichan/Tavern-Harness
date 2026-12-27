import { trimEdgeNewlines } from './strings';

export interface GroupableChatMessage {
  id?: number | null;
  role: string;
  speakerParticipantId: number | null;
  loopIndex: number | null;
  content: string;
  attachments: readonly unknown[];
}

export interface ExecutionMessageGrouping<T extends GroupableChatMessage> {
  /** anchor id → 归并到该锚点的连续执行消息（最后一项为正文消息）。 */
  groupsByAnchorId: Map<number, T[]>;
  /** 被归并、不再单独渲染的 assistant 消息 id。 */
  mergedMessageIds: Set<number>;
}

/**
 * 把同一发言者、同一循环内连续的 assistant 执行消息归并到一条正文消息下，
 * 让它们共享一个执行轨迹（思考 + 工具调用）。
 *
 * 带工具调用的 assistant 消息即使同时带有正文，也仍留在当前执行分组里：
 * 分组内所有消息的正文由 combineExecutionBodies 在同一个气泡中展示。
 * 只有不再调用工具的正文消息才结束本组。
 */
export function groupExecutionMessages<T extends GroupableChatMessage>(
  messages: readonly T[],
  callsByMessageId: ReadonlyMap<number, readonly unknown[]>,
): ExecutionMessageGrouping<T> {
  const groupsByAnchorId = new Map<number, T[]>();
  const mergedMessageIds = new Set<number>();
  let pending: T[] = [];

  const finishPending = () => {
    if (pending.length > 1 && pending[0].id != null) {
      groupsByAnchorId.set(pending[0].id, [...pending]);
      for (const message of pending.slice(1)) {
        if (message.id != null) mergedMessageIds.add(message.id);
      }
    }
    pending = [];
  };

  for (const message of messages) {
    if (message.role === 'user' || message.role === 'system') {
      finishPending();
      continue;
    }
    if (message.role !== 'assistant') continue;

    const sameTurn = pending.length === 0 || pending.every((source) =>
      source.speakerParticipantId === message.speakerParticipantId && source.loopIndex === message.loopIndex
    );
    if (!sameTurn) finishPending();
    pending.push(message);

    const calls = message.id == null ? [] : (callsByMessageId.get(message.id) ?? []);
    const hasBody = trimEdgeNewlines(message.content).length > 0 || message.attachments.length > 0;
    if (hasBody && calls.length === 0) finishPending();
  }
  finishPending();

  return { groupsByAnchorId, mergedMessageIds };
}

/** 带工具调用且带正文的 assistant 消息：正文同时保留在气泡与执行轨迹中。 */
export function toolCallBodyMessages<T extends GroupableChatMessage>(
  messages: readonly T[],
  callsByMessageId: ReadonlyMap<number, readonly unknown[]>,
): T[] {
  return messages.filter((message) => {
    if (message.role !== 'assistant' || message.id == null) return false;
    const calls = callsByMessageId.get(message.id) ?? [];
    return calls.length > 0 && trimEdgeNewlines(message.content).length > 0;
  });
}

/** 需要各自渲染为独立气泡的执行消息（正文或附件非空）。 */
export function bodyBubbleMessages<T extends GroupableChatMessage>(
  messages: readonly T[],
): T[] {
  return messages.filter((message) =>
    trimEdgeNewlines(message.content).length > 0 || message.attachments.length > 0,
  );
}
