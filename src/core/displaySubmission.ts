export type DisplaySubmissionAccess = 'available' | 'unavailable';
export type PostSubmitBehavior = 'keep-open' | 'close';

export const DISPLAY_SUBMIT_MESSAGE_TYPE = 'tavern-harness:submit-user-message';
export const DISPLAY_SUBMIT_RESULT_TYPE = 'tavern-harness:submit-user-message-result';

export interface DisplaySubmitRequest {
  type: typeof DISPLAY_SUBMIT_MESSAGE_TYPE;
  requestId?: string;
  message: string;
}

export function createDisplayInstanceId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `display-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function normalizeDisplaySubmissionAccess(
  kind: string,
  value: unknown,
): DisplaySubmissionAccess {
  return kind === 'html' && value === 'available' ? 'available' : 'unavailable';
}

export function normalizePostSubmitBehavior(
  kind: string,
  value: unknown,
  submissionAccess: DisplaySubmissionAccess,
): PostSubmitBehavior {
  return kind === 'html' && submissionAccess === 'available' && value === 'close'
    ? 'close'
    : 'keep-open';
}

export function normalizeDisplaySubmissionOptions(
  kind: string,
  allowMessageSubmission: unknown,
  postSubmitBehavior: unknown,
): {
  submissionAccess: DisplaySubmissionAccess;
  postSubmitBehavior: PostSubmitBehavior;
} {
  const submissionAccess = normalizeDisplaySubmissionAccess(
    kind,
    allowMessageSubmission === true ? 'available' : 'unavailable',
  );
  return {
    submissionAccess,
    postSubmitBehavior: normalizePostSubmitBehavior(kind, postSubmitBehavior, submissionAccess),
  };
}

export function postDisplaySubmitResult(
  target: { postMessage(message: unknown, targetOrigin: string): void } | null,
  accepted: boolean,
  requestId?: string,
): void {
  target?.postMessage({
    type: DISPLAY_SUBMIT_RESULT_TYPE,
    requestId,
    accepted,
  }, '*');
}

export function postDisplaySubmitAccepted(
  target: { postMessage(message: unknown, targetOrigin: string): void } | null,
  requestId?: string,
): void {
  postDisplaySubmitResult(target, true, requestId);
}

export function shouldReloadHtmlPreview(
  kind: string,
  previousInstanceId: string,
  nextInstanceId: string,
): boolean {
  return kind === 'html' && previousInstanceId !== nextInstanceId;
}

export function parseDisplaySubmitRequest(value: unknown): DisplaySubmitRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  if (request.type !== DISPLAY_SUBMIT_MESSAGE_TYPE || typeof request.message !== 'string') return null;
  const message = request.message.trim();
  const requestId = typeof request.requestId === 'string' && request.requestId ? request.requestId : undefined;
  if (!message) return null;
  return requestId
    ? { type: DISPLAY_SUBMIT_MESSAGE_TYPE, requestId, message }
    : { type: DISPLAY_SUBMIT_MESSAGE_TYPE, message };
}
