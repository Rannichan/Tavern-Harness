import assert from 'node:assert/strict';
import test from 'node:test';
import { availableImageProviderKinds, IMAGE_PROVIDER_KINDS } from '../src/core/imageGeneration.ts';

test('image provider types can each be added at most once', () => {
  const providers = [
    { id: 1, kind: 'bailian-token-plan', apiKey: 'one', isEnabled: true, createdAt: 1 },
    { id: 2, kind: 'comfyui', apiKey: '', isEnabled: true, createdAt: 2 },
  ];

  assert.deepEqual(IMAGE_PROVIDER_KINDS, ['bailian-token-plan', 'comfyui-cloud', 'comfyui']);
  assert.deepEqual(availableImageProviderKinds(providers), ['comfyui-cloud']);
  assert.deepEqual(availableImageProviderKinds([...providers, { ...providers[1], id: 3 }]), ['comfyui-cloud']);
});

test('all image provider types are available before one is configured', () => {
  assert.deepEqual(availableImageProviderKinds([]), IMAGE_PROVIDER_KINDS);
});
