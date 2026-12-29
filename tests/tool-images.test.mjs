import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const {
  sniffToolImageMime,
  selectLiveToolImages,
  stringifyRequestForLog,
  isLikelyImageInputRejection,
} = await vite.ssrLoadModule('/src/core/tools/toolImages.ts');

function image(id, overrides = {}) {
  return {
    dataUrl: `data:image/webp;base64,${id}`,
    path: `${id}.png`,
    mime: 'image/png',
    width: 100,
    height: 100,
    bytes: 10,
    digest: id,
    ...overrides,
  };
}

test('image MIME sniffing uses magic bytes for the supported formats', () => {
  assert.equal(sniffToolImageMime(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(sniffToolImageMime(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffToolImageMime(Uint8Array.from(Buffer.from('GIF89a'))), 'image/gif');
  assert.equal(sniffToolImageMime(Uint8Array.from(Buffer.from('RIFF0000WEBP'))), 'image/webp');
  assert.equal(sniffToolImageMime(Uint8Array.from(Buffer.from('<svg></svg>'))), null);
});

test('selection keeps only the four most recent images', () => {
  const entries = ['a', 'b', 'c', 'd', 'e'].map((id) => [image(id)]);
  const selected = selectLiveToolImages(entries);
  assert.deepEqual(selected.map((images) => images.map((img) => img.path)), [
    [],
    ['b.png'],
    ['c.png'],
    ['d.png'],
    ['e.png'],
  ]);
});

test('a newer read of the same path supersedes the older version', () => {
  const selected = selectLiveToolImages([
    [image('old', { path: 'shot.png' })],
    [image('new', { path: 'shot.png' })],
  ]);
  assert.equal(selected[0].length, 0);
  assert.equal(selected[1][0].digest, 'new');
});

test('identical live images are only sent once', () => {
  const selected = selectLiveToolImages([[image('same')], [image('same')]]);
  assert.equal(selected[0].length, 0);
  assert.equal(selected[1].length, 1);
});

test('the pixel budget drops older images, but never drops the newest one', () => {
  const selected = selectLiveToolImages(
    ['a', 'b', 'c'].map((id) => [image(id, { width: 600, height: 600 })]),
    { maxImages: 4, maxTotalPixels: 1_000_000 },
  );
  assert.equal(selected[0].length, 0);
  assert.equal(selected[1].length, 1);
  assert.equal(selected[2].length, 1);

  const onlyImage = selectLiveToolImages([[image('huge', { width: 5000, height: 5000 })]], { maxTotalPixels: 100 });
  assert.equal(onlyImage[0].length, 1);
});

test('request logs redact data URLs without touching the source request', () => {
  const request = {
    model: 'vision-model',
    messages: [{
      role: 'tool',
      tool_call_id: 'call_1',
      content: [
        { type: 'text', text: 'OK: Read image shot.png' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      ],
    }],
  };
  const logged = stringifyRequestForLog(request);
  assert.ok(logged.includes('Read image shot.png'));
  assert.ok(logged.includes('[data:image/png;base64; '));
  assert.ok(logged.includes('bytes omitted from log'));
  assert.ok(!logged.includes('AAAA'));
  assert.equal(request.messages[0].content[1].image_url.url, 'data:image/png;base64,AAAA');
});

test('only client errors or explicit image-input messages trigger a downgrade retry', () => {
  assert.equal(isLikelyImageInputRejection('HTTP 400: invalid content type: image_url is not supported'), true);
  assert.equal(isLikelyImageInputRejection('HTTP 422: Unprocessable Entity'), true);
  assert.equal(isLikelyImageInputRejection('HTTP 401: invalid api key'), false);
  assert.equal(isLikelyImageInputRejection('HTTP 429: rate limit exceeded'), false);
  assert.equal(isLikelyImageInputRejection('network connection lost'), false);
  assert.equal(isLikelyImageInputRejection('HTTP 500: image input unsupported'), true);
});
