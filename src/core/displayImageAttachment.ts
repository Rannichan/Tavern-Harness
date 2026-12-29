/**
 * 交互式 HTML 展示窗口提交的图片附件。
 *
 * 入口只接受 iframe 已持有的 Blob/File，由宿主根据文件字节识别类型并转成
 * 消息现有的 data URL 附件格式。不会按 URL 或工作区路径读取文件。
 */

export const DISPLAY_IMAGE_LIMITS = {
  maxImages: 4,
  maxBytesPerImage: 5 * 1024 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
  maxDimension: 8192,
  maxPixels: 25_000_000,
} as const;

export type DisplayImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

export type DisplayImageFailureReason =
  | 'invalid-image'
  | 'too-many-images'
  | 'empty-image'
  | 'image-too-large'
  | 'total-too-large'
  | 'unsupported-image'
  | 'unreadable-image'
  | 'invalid-dimensions';

export interface PreparedDisplayImage {
  dataUrl: string;
  name: string;
}

export type DisplayImagePreparationResult =
  | { ok: true; images: PreparedDisplayImage[] }
  | { ok: false; reason: DisplayImageFailureReason };

export type DisplayImageDecoder = (blob: Blob) => Promise<{ width: number; height: number }>;

export function detectDisplayImageMime(bytes: Uint8Array): DisplayImageMime | null {
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return 'image/png';

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'image/webp';

  return null;
}

export function validateDisplayImageDimensions(width: number, height: number): boolean {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return false;
  return width <= DISPLAY_IMAGE_LIMITS.maxDimension
    && height <= DISPLAY_IMAGE_LIMITS.maxDimension
    && width * height <= DISPLAY_IMAGE_LIMITS.maxPixels;
}

function validateDisplayImageCollection(
  images: readonly Blob[],
): { ok: true } | { ok: false; reason: DisplayImageFailureReason } {
  if (images.length > DISPLAY_IMAGE_LIMITS.maxImages) return { ok: false, reason: 'too-many-images' };
  let totalBytes = 0;
  for (const image of images) {
    if (typeof Blob === 'undefined' || !(image instanceof Blob)) {
      return { ok: false, reason: 'invalid-image' };
    }
    if (image.size <= 0) return { ok: false, reason: 'empty-image' };
    if (image.size > DISPLAY_IMAGE_LIMITS.maxBytesPerImage) {
      return { ok: false, reason: 'image-too-large' };
    }
    totalBytes += image.size;
    if (totalBytes > DISPLAY_IMAGE_LIMITS.maxTotalBytes) {
      return { ok: false, reason: 'total-too-large' };
    }
  }
  return { ok: true };
}

function displayImageExtension(mime: DisplayImageMime): string {
  return mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
}

function displayImageName(blob: Blob, index: number, mime: DisplayImageMime): string {
  const rawName = (blob as Blob & { name?: unknown }).name;
  const name = typeof rawName === 'string'
    ? rawName.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120)
    : '';
  return name || `image-${index + 1}.${displayImageExtension(mime)}`;
}

function displayImageDataUrl(bytes: Uint8Array, mime: DisplayImageMime): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

async function decodeDisplayImage(blob: Blob): Promise<{ width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

/**
 * 全部图片校验并准备好之后才返回结果；任意一张失败时整条消息不接受。
 */
export async function prepareDisplayImages(
  images: readonly Blob[],
  options: { decode?: DisplayImageDecoder } = {},
): Promise<DisplayImagePreparationResult> {
  if (images.length === 0) return { ok: true, images: [] };
  const sizeCheck = validateDisplayImageCollection(images);
  if (!sizeCheck.ok) return sizeCheck;

  const decode = options.decode ?? decodeDisplayImage;
  const prepared: PreparedDisplayImage[] = [];
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await image.arrayBuffer());
    } catch {
      return { ok: false, reason: 'unreadable-image' };
    }

    const mime = detectDisplayImageMime(bytes);
    if (!mime) return { ok: false, reason: 'unsupported-image' };

    let dimensions: { width: number; height: number };
    try {
      // 交给解码器的 Blob 使用嗅探出的类型，不信任 iframe 提供的 MIME。
      dimensions = await decode(new Blob([new Uint8Array(bytes)], { type: mime }));
    } catch {
      return { ok: false, reason: 'unreadable-image' };
    }
    if (!validateDisplayImageDimensions(dimensions.width, dimensions.height)) {
      return { ok: false, reason: 'invalid-dimensions' };
    }

    try {
      prepared.push({
        dataUrl: displayImageDataUrl(bytes, mime),
        name: displayImageName(image, index, mime),
      });
    } catch {
      return { ok: false, reason: 'unreadable-image' };
    }
  }
  return { ok: true, images: prepared };
}
