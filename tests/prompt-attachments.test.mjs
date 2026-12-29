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
