import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { test } from 'node:test';
import {
  DISPLAY_IMAGE_LIMITS,
  detectDisplayImageMime,
  prepareDisplayImages,
  validateDisplayImageDimensions,
} from '../src/core/displayImageAttachment.ts';

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const WEBP_HEADER = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

const squareDecoder = async () => ({ width: 100, height: 100 });

test('image type is detected from bytes, not the supplied Blob type', async () => {
  assert.equal(detectDisplayImageMime(PNG_HEADER), 'image/png');
  assert.equal(detectDisplayImageMime(JPEG_HEADER), 'image/jpeg');
  assert.equal(detectDisplayImageMime(WEBP_HEADER), 'image/webp');
  assert.equal(detectDisplayImageMime(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(detectDisplayImageMime(new TextEncoder().encode('<html></html>')), null);

  let decodedType = '';
  const result = await prepareDisplayImages(
    [new Blob([PNG_HEADER], { type: 'application/octet-stream' })],
    {
      decode: async (blob) => {
        decodedType = blob.type;
        return { width: 100, height: 100 };
      },
    },
  );
  assert.equal(result.ok, true);
  assert.equal(decodedType, 'image/png');
  assert.equal(result.images[0].dataUrl, `data:image/png;base64,${Buffer.from(PNG_HEADER).toString('base64')}`);
  assert.equal(result.images[0].name, 'image-1.png');
});

test('rendered images keep File names and receive host-generated data URLs', async () => {
  const image = new File([PNG_HEADER], '  chart.png  ');
  const result = await prepareDisplayImages([image], { decode: squareDecoder });
  assert.equal(result.ok, true);
  assert.equal(result.images[0].name, 'chart.png');
  assert.match(result.images[0].dataUrl, /^data:image\/png;base64,/);
});

test('image submission rejects empty, unsupported, oversized, and too many images', async () => {
  assert.deepEqual(
    await prepareDisplayImages([new Blob([])], { decode: squareDecoder }),
    { ok: false, reason: 'empty-image' },
  );
  assert.deepEqual(
    await prepareDisplayImages([new Blob(['not an image'])], { decode: squareDecoder }),
    { ok: false, reason: 'unsupported-image' },
  );
  assert.deepEqual(
    await prepareDisplayImages(
      [new Blob([new Uint8Array(DISPLAY_IMAGE_LIMITS.maxBytesPerImage + 1)])],
      { decode: squareDecoder },
    ),
    { ok: false, reason: 'image-too-large' },
  );
  assert.deepEqual(
    await prepareDisplayImages(
      Array.from({ length: DISPLAY_IMAGE_LIMITS.maxImages + 1 }, () => new Blob([PNG_HEADER])),
      { decode: squareDecoder },
    ),
    { ok: false, reason: 'too-many-images' },
  );
});

test('total image size is limited before any image is accepted', async () => {
  const bytes = 4 * 1024 * 1024;
  const result = await prepareDisplayImages(
    Array.from({ length: 3 }, () => new Blob([new Uint8Array(bytes)])),
    { decode: squareDecoder },
  );
  assert.deepEqual(result, { ok: false, reason: 'total-too-large' });
});

test('a decode failure or excessive pixel dimensions rejects the whole image', async () => {
  assert.deepEqual(
    await prepareDisplayImages([new Blob([PNG_HEADER])], {
      decode: async () => { throw new Error('decode failed'); },
    }),
    { ok: false, reason: 'unreadable-image' },
  );
  assert.deepEqual(
    await prepareDisplayImages([new Blob([PNG_HEADER])], {
      decode: async () => ({ width: 9000, height: 100 }),
    }),
    { ok: false, reason: 'invalid-dimensions' },
  );
  assert.equal(validateDisplayImageDimensions(5000, 5000), true);
  assert.equal(validateDisplayImageDimensions(5001, 5000), false);
});
