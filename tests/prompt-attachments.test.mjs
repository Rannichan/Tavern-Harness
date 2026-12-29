import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const { buildNetworkMessagesForSession } = await vite.ssrLoadModule('/src/core/prompts.ts');

const IMAGE_A = 'data:image/png;base64,AAAA';
const IMAGE_B = 'data:image/webp;base64,BBBB';

function message(overrides = {}) {
  return {
    role: 'user',
    content: '看看这张图',
    speakerParticipantId: null,
    speakerName: null,
    thinkingContent: null,
    toolCallsJson: '[]',
    toolCallId: null,
    attachments: [IMAGE_A],
    ...overrides,
  };
}

test('standard sessions send user images as native image_url content parts', () => {
  const messages = buildNetworkMessagesForSession({
    messages: [message()],
    session: { mode: 'STANDARD' },
    participants: [],
    activeSpeakerParticipantId: null,
  });

  assert.deepEqual(messages[0].content, [
    { type: 'text', text: '看看这张图' },
    { type: 'image_url', image_url: { url: IMAGE_A } },
  ]);
});

test('image-only messages contain only native image parts and no text-part fallback', () => {
  const messages = buildNetworkMessagesForSession({
    messages: [message({ content: '', attachments: [IMAGE_A, IMAGE_B] })],
    session: { mode: 'STANDARD' },
    participants: [],
    activeSpeakerParticipantId: null,
  });

  assert.deepEqual(messages[0].content, [
    { type: 'image_url', image_url: { url: IMAGE_A } },
    { type: 'image_url', image_url: { url: IMAGE_B } },
  ]);
});

test('group speaker labels stay in the text part alongside native image attachments', () => {
  const messages = buildNetworkMessagesForSession({
    messages: [message({ speakerParticipantId: 7, speakerName: 'Alice' })],
    session: { mode: 'GROUP' },
    participants: [{
      sessionId: 1,
      participantId: 7,
      kind: 'NPC',
      npcId: 1,
      displayName: 'Alice',
      seatOrder: 0,
    }],
    activeSpeakerParticipantId: null,
  });

  assert.deepEqual(messages[0], {
    role: 'user',
    content: [
      { type: 'text', text: '[Alice] 看看这张图' },
      { type: 'image_url', image_url: { url: IMAGE_A } },
    ],
  });
});

function toolImage(index, overrides = {}) {
  return {
    dataUrl: `data:image/png;base64,TOOL${index}`,
    path: `shot-${index}.png`,
    mime: 'image/png',
    width: 100,
    height: 100,
    bytes: 10,
    digest: `tool-${index}`,
    ...overrides,
  };
}

function assistantToolCalls(callIds) {
  return {
    role: 'assistant',
    content: '',
    speakerParticipantId: null,
    speakerName: null,
    thinkingContent: null,
    toolCallsJson: JSON.stringify(callIds.map((id) => ({ id, name: 'file_read', argumentsJson: '{}', contentOffset: 0 }))),
    toolCallId: null,
    attachments: [],
  };
}

function toolMessage(callId, toolImages = [], overrides = {}) {
  return {
    role: 'tool',
    content: `OK: Read image ${callId}.png`,
    speakerParticipantId: null,
    speakerName: null,
    thinkingContent: null,
    toolCallsJson: '[]',
    toolCallId: callId,
    attachments: [],
    toolImages,
    ...overrides,
  };
}

const STANDARD_SESSION = { mode: 'STANDARD' };

test('tool images are sent as image parts inside the tool message, with no synthetic user turn', () => {
  const messages = buildNetworkMessagesForSession({
    messages: [
      message(),
      assistantToolCalls(['call_img']),
      toolMessage('call_img', [toolImage(1)]),
    ],
    session: STANDARD_SESSION,
    participants: [],
    activeSpeakerParticipantId: null,
  });

  const tool = messages.find((candidate) => candidate.role === 'tool');
  assert.deepEqual(tool.content, [
    { type: 'text', text: 'OK: Read image call_img.png' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,TOOL1' } },
  ]);
  assert.equal(messages.filter((candidate) => candidate.role === 'user').length, 1);
  assert.equal(messages.at(-1).role, 'tool');
});

test('only the four newest tool images are sent; older tool results fall back to text', () => {
  const callIds = ['img1', 'img2', 'img3', 'img4', 'img5'];
  const messages = buildNetworkMessagesForSession({
    messages: [
      message(),
      assistantToolCalls(callIds),
      ...callIds.map((id, index) => toolMessage(id, [toolImage(index + 1)])),
    ],
    session: STANDARD_SESSION,
    participants: [],
    activeSpeakerParticipantId: null,
  });

  const results = messages.filter((candidate) => candidate.role === 'tool');
  assert.equal(results.length, 5);
  assert.equal(typeof results[0].content, 'string');
  for (const result of results.slice(1)) {
    assert.ok(Array.isArray(result.content));
    assert.equal(result.content.filter((part) => part.type === 'image_url').length, 1);
  }
});

test('tool message attachments without toolImages stay text-only', () => {
  const messages = buildNetworkMessagesForSession({
    messages: [
      message(),
      assistantToolCalls(['call_plain']),
      toolMessage('call_plain', [], { attachments: [IMAGE_A] }),
    ],
    session: STANDARD_SESSION,
    participants: [],
    activeSpeakerParticipantId: null,
  });
  const tool = messages.find((candidate) => candidate.role === 'tool');
  assert.equal(typeof tool.content, 'string');
  assert.equal(tool.content, 'OK: Read image call_plain.png');
});
