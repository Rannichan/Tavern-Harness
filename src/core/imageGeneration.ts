import type { ImageProvider } from '../types/models';

export const IMAGE_MODELS = [
  'qwen-image-3.0-pro',
  'qwen-image-2.0-pro',
  'qwen-image-2.0',
  'wan2.7-image',
  'wan2.7-image-pro',
] as const;

export function imageProviderModels(provider: ImageProvider): string[] {
  if (provider.kind !== 'comfyui' && provider.kind !== 'comfyui-cloud') return [...IMAGE_MODELS];
  const models = provider.models?.filter((model) => model.trim()).map((model) => model.trim()) ?? [];
  return models.length > 0 ? models : (provider.checkpoint?.trim() ? [provider.checkpoint.trim()] : []);
}

export async function fetchComfyUiModels(baseUrl: string, apiKey = '', cloud = false): Promise<string[]> {
  const response = await fetch('/api-v3/image/comfyui/models', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, apiKey, cloud }),
  });
  const payload = await response.json().catch(() => null) as { models?: unknown; message?: string } | null;
  if (!response.ok || !Array.isArray(payload?.models)) {
    throw new Error(payload?.message || `Unable to load Comfy UI models (HTTP ${response.status})`);
  }
  return payload.models.filter((model): model is string => typeof model === 'string');
}

interface GenerateImageResult {
  dataUrl: string;
  mimeType: string;
  width: number | null;
  height: number | null;
}

export async function generateImage(
  providerId: number,
  prompt: string,
  model: string,
  size = '1024*1024',
): Promise<GenerateImageResult> {
  const response = await fetch('/api-v3/image/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ providerId, prompt, model, size }),
  });
  const payload = await response.json().catch(() => null) as (GenerateImageResult & { message?: string }) | null;
  if (!response.ok || !payload?.dataUrl) {
    throw new Error(payload?.message || `Image generation failed (HTTP ${response.status})`);
  }
  return payload;
}
