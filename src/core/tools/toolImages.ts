import type { ToolImageAttachment } from '../../types/models';

/** file_read 读取图片时使用的归一化与回合内保留限制。 */
export const TOOL_IMAGE_LIMITS = {
  /** 同一个 agent 回合内最多同时发给模型的图片数量。 */
  maxLiveImages: 4,
  /** 同一个 agent 回合内同时发给模型的图片像素总量上限。 */
  maxTotalPixels: 8_000_000,
  /** 单张图片归一化后的长边上限。 */
  maxLongEdge: 1536,
  /** 原图大小 / 像素上限（与 preview_read 的 8MB 限制对齐）。 */
  maxSourceBytes: 8 * 1024 * 1024,
  maxSourcePixels: 25_000_000,
  /** 单张归一化后的字节上限，超出则继续降质量 / 降尺寸。 */
  maxOutputBytes: 1024 * 1024,
} as const;

export type ToolImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

const SUPPORTED_IMAGE_MIMES = 'PNG, JPEG, WebP, GIF';

function startsWithBytes(bytes: Uint8Array, expected: readonly number[]): boolean {
  if (bytes.length < expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[i] !== expected[i]) return false;
  }
  return true;
}

/** 根据文件头判断图片类型；不信任扩展名。 */
export function sniffToolImageMime(bytes: Uint8Array): ToolImageMime | null {
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61])
    || startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) {
    return 'image/gif';
  }
  if (
    startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46])
    && bytes.length >= 12
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/** 解析 base64 或 data URL 的字节内容。 */
export function bytesFromBase64(base64OrDataUrl: string): Uint8Array {
  const comma = base64OrDataUrl.indexOf(',');
  const raw = base64OrDataUrl.startsWith('data:') && comma >= 0
    ? base64OrDataUrl.slice(comma + 1)
    : base64OrDataUrl;
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** 非安全上下文也无需 crypto.subtle 的轻量内容摘要，仅用于去重 / 同路径版本判断。 */
export function digestBytes(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i += 1) {
    const value = bytes[i]!;
    h1 ^= value;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ value, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  return `${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}-${bytes.length.toString(16)}`;
}

function encodedByteLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function drawScaled(bitmap: ImageBitmap, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Canvas is unavailable for image processing');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function encodeCanvas(canvas: HTMLCanvasElement, quality: number): { dataUrl: string; bytes: number } {
  const webp = canvas.toDataURL('image/webp', quality);
  const dataUrl = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return { dataUrl, bytes: encodedByteLength(base64) };
}

/**
 * 校验并归一化工具读取的图片。
 * 输出单张体积受控的 WebP（必要时回退 PNG），仅供当前回合的模型上下文使用。
 */
export async function normalizeToolImage(input: { base64: string; path: string }): Promise<ToolImageAttachment> {
  const sourceBytes = bytesFromBase64(input.base64);
  if (sourceBytes.length > TOOL_IMAGE_LIMITS.maxSourceBytes) {
    throw new Error(
      `Image is too large to read (${(sourceBytes.length / (1024 * 1024)).toFixed(1)} MB; limit ${TOOL_IMAGE_LIMITS.maxSourceBytes / (1024 * 1024)} MB)`
    );
  }
  const mime = sniffToolImageMime(sourceBytes);
  if (!mime) {
    throw new Error(`Unsupported image format; file_read supports ${SUPPORTED_IMAGE_MIMES} images`);
  }
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new Error('Image decoding is unavailable in this environment');
  }

  let bitmap: ImageBitmap | null = null;
  try {
    try {
      bitmap = await createImageBitmap(new Blob([new Uint8Array(sourceBytes)], { type: mime }));
    } catch {
      throw new Error(`Image could not be decoded (${mime})`);
    }
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;
    if (!sourceWidth || !sourceHeight || sourceWidth * sourceHeight > TOOL_IMAGE_LIMITS.maxSourcePixels) {
      throw new Error(`Image dimensions are too large (${sourceWidth}x${sourceHeight})`);
    }

    const scale = Math.min(1, TOOL_IMAGE_LIMITS.maxLongEdge / Math.max(sourceWidth, sourceHeight));
    let width = Math.max(1, Math.round(sourceWidth * scale));
    let height = Math.max(1, Math.round(sourceHeight * scale));
    let quality = 0.9;
    let canvas = drawScaled(bitmap, width, height);
    let encoded = encodeCanvas(canvas, quality);

    for (let attempt = 0; encoded.bytes > TOOL_IMAGE_LIMITS.maxOutputBytes && attempt < 7; attempt += 1) {
      if (quality > 0.62) {
        quality = Math.max(0.6, quality - 0.1);
      } else {
        width = Math.max(1, Math.round(width * 0.85));
        height = Math.max(1, Math.round(height * 0.85));
        canvas = drawScaled(bitmap, width, height);
        quality = 0.8;
      }
      encoded = encodeCanvas(canvas, quality);
    }
    if (encoded.bytes > TOOL_IMAGE_LIMITS.maxOutputBytes) {
      throw new Error(`Image is still too large after downscaling (${encoded.bytes} bytes)`);
    }

    return {
      dataUrl: encoded.dataUrl,
      path: input.path,
      mime,
      width,
      height,
      bytes: encoded.bytes,
      digest: digestBytes(sourceBytes),
    };
  } finally {
    bitmap?.close();
  }
}

export interface ToolImageSelectionLimits {
  maxImages?: number;
  maxTotalPixels?: number;
}

/**
 * 在当前回合的图片列表里从新到旧挑选要发给模型的图片：
 * - 最多 maxImages 张、总像素不超过 maxTotalPixels（最新一张无论如何保留）；
 * - 同一路径的旧版本不再发送；内容摘要相同的重复图片只保留一份。
 *
 * 参数与返回值都是“每条 tool 消息对应的图片数组”，空数组表示该消息只发文本。
 */
export function selectLiveToolImages(
  entries: readonly (readonly ToolImageAttachment[])[],
  limits: ToolImageSelectionLimits = {},
): ToolImageAttachment[][] {
  const maxImages = limits.maxImages ?? TOOL_IMAGE_LIMITS.maxLiveImages;
  const maxTotalPixels = limits.maxTotalPixels ?? TOOL_IMAGE_LIMITS.maxTotalPixels;
  const selectedReversed = entries.map(() => [] as ToolImageAttachment[]);
  const seenPaths = new Set<string>();
  const seenDigests = new Set<string>();
  let count = 0;
  let pixels = 0;

  for (let entryIndex = entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
    const images = entries[entryIndex] ?? [];
    for (let imageIndex = images.length - 1; imageIndex >= 0; imageIndex -= 1) {
      const image = images[imageIndex];
      if (!image || !image.dataUrl) continue;
      const pathKey = image.path;
      if (pathKey && seenPaths.has(pathKey)) continue;
      const digestKey = image.digest || image.dataUrl;
      if (seenDigests.has(digestKey)) continue;
      const imagePixels = Math.max(0, image.width * image.height);
      const isNewest = count === 0;
      if (!isNewest && (count >= maxImages || pixels + imagePixels > maxTotalPixels)) continue;

      selectedReversed[entryIndex]!.push(image);
      if (pathKey) seenPaths.add(pathKey);
      seenDigests.add(digestKey);
      count += 1;
      pixels += imagePixels;
    }
  }

  return selectedReversed.map((images) => images.reverse());
}

/**
 * raw 请求日志中脱敏 data URL（图片 / 视频附件），避免把 base64 原样写入数据库。
 * 仅用于日志副本，实际发给 Provider 的请求体不受影响。
 */
export function stringifyRequestForLog(request: unknown): string {
  return JSON.stringify(request, (_key, value) => {
    if (typeof value === 'string' && value.startsWith('data:')) {
      const comma = value.indexOf(',');
      const header = comma >= 0 ? value.slice(0, comma) : 'data:';
      const bytes = comma >= 0 ? encodedByteLength(value.slice(comma + 1)) : 0;
      return `[${header}; ${bytes} bytes omitted from log]`;
    }
    return value;
  });
}

/**
 * 区分“带图片被端点拒绝”和网络 / 鉴权 / 限流等其它错误。
 * 4xx 客户端错误在请求确实包含工具图片时值得降级重试一次；其余情况只在错误文本明确指向图片输入时才重试。
 */
export function isLikelyImageInputRejection(message: string): boolean {
  const trimmed = message.trim();
  const statusMatch = /^HTTP\s+(\d{3})/i.exec(trimmed);
  const friendlyImageFailure = /image|vision|multimodal/i.test(trimmed)
    && /(not\s+support|unsupported|invalid|reject|only.*text|expected.*string)/i.test(trimmed);
  if (!statusMatch) return friendlyImageFailure;
  const status = Number(statusMatch[1]);
  if (status === 400 || status === 413 || status === 415 || status === 422) return true;
  return friendlyImageFailure;
}
