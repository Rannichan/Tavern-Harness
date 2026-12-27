import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const { bodyBubbleMessages, groupExecutionMessages, toolCallBodyMessages } = await vite.ssrLoadModule('/src/core/chatExecutionGroups.ts');

let nextId = 1;
function assistant(overrides = {}) {
  return {
    id: nextId++,
    role: 'assistant',
    speakerParticipantId: 7,
    loopIndex: 0,
    content: '',
    attachments: [],
    toolCalls: [],
    ...overrides,
  };
}

function callsByMessageId(messages) {
  return new Map(
    messages.filter((message) => message.role === 'assistant').map((message) => [message.id, message.toolCalls]),
  );
}

function group(messages) {
  return groupExecutionMessages(messages, callsByMessageId(messages));
}

test('groups tool-only execution steps with the final body into one bubble', () => {
  const first = assistant();
  const second = assistant();
  const final = assistant({ content: '最终答复' });
  const merged = group([first, second, final]);

  assert.deepEqual(merged.groupsByAnchorId.get(first.id), [first, second, final]);
  assert.deepEqual([...merged.mergedMessageIds], [second.id, final.id]);
});

test('keeps a body generated alongside a tool call in the same execution group', () => {
  const withBodyAndCall = assistant({ content: '我先查一下天气。', toolCalls: [{ id: 'call_1' }] });
  const final = assistant({ content: '明天晴。' });
  const merged = group([withBodyAndCall, final]);
  const grouped = merged.groupsByAnchorId.get(withBodyAndCall.id);

  assert.deepEqual(grouped, [withBodyAndCall, final]);
  assert.deepEqual([...merged.mergedMessageIds], [final.id]);
  assert.deepEqual(toolCallBodyMessages(grouped, callsByMessageId(grouped)), [withBodyAndCall]);
});

test('keeps every intermediate body inside the same multi-step execution group', () => {
  const toolOnly = assistant({ toolCalls: [{ id: 'call_1' }] });
  const withBodyAndCall = assistant({ content: '正在读取文件……', toolCalls: [{ id: 'call_2' }] });
  const final = assistant({ content: '文件里是这些内容。' });
  const merged = group([toolOnly, withBodyAndCall, final]);
  const grouped = merged.groupsByAnchorId.get(toolOnly.id);

  assert.deepEqual(grouped, [toolOnly, withBodyAndCall, final]);
  assert.deepEqual([...merged.mergedMessageIds], [withBodyAndCall.id, final.id]);
  assert.deepEqual(toolCallBodyMessages(grouped, callsByMessageId(grouped)), [withBodyAndCall]);
});

test('never groups across user messages or different speakers / loops', () => {
  const first = assistant();
  const afterUser = assistant({ content: '回答' });
  const user = { id: nextId++, role: 'user', speakerParticipantId: null, loopIndex: 0, content: '你好', attachments: [] };
  const merged = group([first, user, afterUser]);
  assert.equal(merged.groupsByAnchorId.size, 0);
  assert.equal(merged.mergedMessageIds.size, 0);

  const otherSpeaker = assistant({ content: '另一个角色' });
  otherSpeaker.speakerParticipantId = 8;
  assert.equal(group([first, otherSpeaker]).groupsByAnchorId.size, 0);

  const nextLoop = assistant({ content: '下一轮' });
  nextLoop.loopIndex = 1;
  assert.equal(group([first, nextLoop]).groupsByAnchorId.size, 0);
});

test('treats a body-only message without tool calls as the end of the group', () => {
  const withAttachment = assistant({ attachments: ['data:image/png;base64,xxx'] });
  const toolOnly = assistant();
  const merged = group([withAttachment, toolOnly]);

  assert.equal(merged.groupsByAnchorId.size, 0);
  assert.equal(merged.mergedMessageIds.size, 0);
});

test('identifies only body-bearing assistant messages that call tools', () => {
  const bodyOnly = assistant({ content: '最终答复' });
  const toolOnly = assistant({ toolCalls: [{ id: 'call_1' }] });
  const bodyWithCall = assistant({ content: '先查一下。', toolCalls: [{ id: 'call_2' }] });
  const blankWithCall = assistant({ content: '\n\n', toolCalls: [{ id: 'call_3' }] });
  const messages = [bodyOnly, toolOnly, bodyWithCall, blankWithCall];

  assert.deepEqual(
    toolCallBodyMessages(messages, callsByMessageId(messages)),
    [bodyWithCall],
  );
});

test('renders every body-bearing execution message as its own bubble while keeping tool-call bodies in the trace', () => {
  const stepWithBody = assistant({ content: '先查一下。', toolCalls: [{ id: 'call_1' }] });
  const stepWithoutBody = assistant({ toolCalls: [{ id: 'call_2' }] });
  const stepWithAttachment = assistant({ attachments: ['data:image/png;base64,xxx'] });
  const anotherBodyWithCall = assistant({ content: '再确认一下。', toolCalls: [{ id: 'call_3' }] });
  const final = assistant({ content: '最终答复。' });
  const messages = [stepWithBody, stepWithoutBody, stepWithAttachment, anotherBodyWithCall, final];

  assert.deepEqual(
    bodyBubbleMessages(messages),
    [stepWithBody, stepWithAttachment, anotherBodyWithCall, final],
  );
  assert.deepEqual(
    toolCallBodyMessages(messages, callsByMessageId(messages)),
    [stepWithBody, anotherBodyWithCall],
  );
});
