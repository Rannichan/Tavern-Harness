#!/usr/bin/env node
// Server-side SQLite persistence service. It is intentionally reachable only
// through Vite's same-origin proxy; this process itself listens on loopback.

import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeBailianAudioUrl } from './voice-server.mjs';

const PORT = Number(process.argv[2] || process.env.PERSISTENCE_PORT || 17892);
// 记录读写（图片/附件）走大上限；锁和健康检查的请求体很小，单独收紧。
const MAX_RECORD_BODY_BYTES = 30 * 1024 * 1024;
const MAX_CONTROL_BODY_BYTES = 1024 * 1024;
const SERVICE_TOKEN = process.env.PERSISTENCE_SERVICE_TOKEN;
if (!SERVICE_TOKEN) {
  console.error('[persistence-service] missing PERSISTENCE_SERVICE_TOKEN');
  process.exit(1);
}

const dataDir = resolve(process.env.TAVERN_HARNESS_DATA_DIR || join(homedir(), '.tavern-harness'));
mkdirSync(dataDir, { recursive: true });
const databasePath = join(dataDir, 'tavern-harness.sqlite');
const database = new DatabaseSync(databasePath);
database.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS app_records (
    collection TEXT NOT NULL,
    record_key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (collection, record_key)
  );
  CREATE INDEX IF NOT EXISTS idx_app_records_collection ON app_records(collection);
  CREATE TABLE IF NOT EXISTS record_sequences (
    collection TEXT PRIMARY KEY,
    next_id INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS service_state (
    state_key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  );
`);

const getServiceState = database.prepare('SELECT value_json FROM service_state WHERE state_key = ?');
const saveServiceState = database.prepare(`
  INSERT INTO service_state (state_key, value_json) VALUES (?, ?)
  ON CONFLICT(state_key) DO UPDATE SET value_json = excluded.value_json
`);
const deleteServiceState = database.prepare('DELETE FROM service_state WHERE state_key = ?');

function loadWriteLock() {
  const row = getServiceState.get('write_lock');
  if (!row) return null;
  try {
    const lock = JSON.parse(row.value_json);
    return typeof lock?.clientId === 'string' && typeof lock?.leaseId === 'string' ? lock : null;
  } catch {
    return null;
  }
}

let writeLock = loadWriteLock();

function setWriteLock(lock) {
  writeLock = lock;
  if (lock) saveServiceState.run('write_lock', JSON.stringify(lock));
  else deleteServiceState.run('write_lock');
}

function json(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  const acceptedEncodings = String(res.req.headers['accept-encoding'] || '').toLowerCase();
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Accept-Encoding',
  };
  let encoded = payload;
  if (payload.length >= 1024 && /\bbr\b/.test(acceptedEncodings)) {
    encoded = brotliCompressSync(payload, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
    });
    headers['Content-Encoding'] = 'br';
  } else if (payload.length >= 1024 && /\bgzip\b/.test(acceptedEncodings)) {
    encoded = gzipSync(payload, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = String(encoded.length);
  res.writeHead(status, headers);
  res.end(encoded);
}

function readJson(req, maxBytes) {
  return new Promise((resolveBody, reject) => {
    let raw = '';
    let bytes = 0;
    let tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      if (tooLarge) return; // 拒绝后继续排空请求体，但不再累计内存
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > maxBytes) {
        tooLarge = true;
        const error = new Error('Request body is too large');
        error.status = 413;
        reject(error);
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (!raw) return resolveBody({});
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

function tokenMatches(value) {
  if (typeof value !== 'string') return false;
  const expected = Buffer.from(SERVICE_TOKEN);
  const actual = Buffer.from(value);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function validCollection(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(value);
}

function validKey(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 255;
}

function validBulkUpdates(value) {
  return Array.isArray(value)
    && value.length <= 10_000
    && value.every((update) => update
      && typeof update === 'object'
      && validKey(update.key)
      && update.changes
      && typeof update.changes === 'object'
      && !Array.isArray(update.changes));
}

function lockState(clientId) {
  return {
    writable: Boolean(writeLock && writeLock.clientId === clientId),
    held: Boolean(writeLock),
  };
}

function requireWriter(clientId) {
  if (!writeLock || writeLock.clientId !== clientId) {
    const error = new Error(writeLock ? 'Another browser currently holds the write lock' : 'Write lock required');
    error.status = 423;
    throw error;
  }
}

function saveRecord(collection, key, value) {
  database.prepare(`
    INSERT INTO app_records (collection, record_key, value_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(collection, record_key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
  `).run(collection, key, JSON.stringify(value), Date.now());
}

const getRecord = database.prepare('SELECT value_json, updated_at FROM app_records WHERE collection = ? AND record_key = ?');
const listRecords = database.prepare('SELECT record_key, value_json, updated_at FROM app_records WHERE collection = ? ORDER BY record_key');
const getMessageRawLog = database.prepare(`
  SELECT json_extract(value_json, '$.rawRequestBody') AS raw_request_body,
         json_extract(value_json, '$.rawResponseBody') AS raw_response_body
  FROM app_records
  WHERE collection = 'messages' AND record_key = ?
`);
const listRecordsByJsonField = database.prepare(`
  SELECT record_key, value_json, updated_at
  FROM app_records
  WHERE collection = ? AND json_extract(value_json, ?) = ?
  ORDER BY record_key
`);
const listStartupRecords = database.prepare(`
  SELECT collection, record_key, value_json, updated_at
  FROM app_records
  WHERE collection IN ('settings', 'providers', 'voiceProviders', 'imageProviders', 'npcs', 'sessions', 'worldBooks', 'tools', 'achievementUnlocks')
  ORDER BY collection, record_key
`);
const deleteRecord = database.prepare('DELETE FROM app_records WHERE collection = ? AND record_key = ?');
const clearCollection = database.prepare('DELETE FROM app_records WHERE collection = ?');
function bulkUpdateRecords(collection, updates) {
  database.exec('BEGIN IMMEDIATE');
  try {
    for (const { key, changes } of updates) {
      const record = getRecord.get(collection, key);
      if (!record) continue;
      saveRecord(collection, key, { ...JSON.parse(record.value_json), ...changes });
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
const nextNumericRecordKey = database.prepare(`
  SELECT COALESCE(MAX(CAST(record_key AS INTEGER)), 0) + 1 AS next_key
  FROM app_records
  WHERE collection = ? AND record_key GLOB '[0-9]*'
`);
const getRecordSequence = database.prepare('SELECT next_id FROM record_sequences WHERE collection = ?');
const saveRecordSequence = database.prepare(`
  INSERT INTO record_sequences (collection, next_id) VALUES (?, ?)
  ON CONFLICT(collection) DO UPDATE SET next_id = excluded.next_id
`);

function allocateNumericRecordId(collection) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const sequence = getRecordSequence.get(collection);
    const initialId = Number(nextNumericRecordKey.get(collection).next_key);
    const id = Math.max(Number(sequence?.next_id) || 0, initialId);
    saveRecordSequence.run(collection, id + 1);
    database.exec('COMMIT');
    return id;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

const COMFY_CLOUD_BASE_URL = process.env.NODE_ENV === 'test' && process.env.COMFY_CLOUD_BASE_URL
  ? process.env.COMFY_CLOUD_BASE_URL
  : 'https://cloud.comfy.org';

function comfyHeaders(apiKey, includeContentType = false) {
  return {
    ...(apiKey ? { 'X-API-Key': apiKey } : {}),
    ...(includeContentType ? { 'Content-Type': 'application/json' } : {}),
  };
}

function comfyUrl(baseUrl, pathname, search = undefined) {
  let url;
  try {
    url = new URL(pathname, `${baseUrl.replace(/\/+$/, '')}/`);
  } catch {
    throw new Error('Invalid Comfy UI URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Comfy UI URL must use HTTP or HTTPS');
  if (search) url.search = new URLSearchParams(search).toString();
  return url;
}

function comfyWorkflow(prompt, checkpoint, width, height) {
  return {
    '3': { class_type: 'KSampler', inputs: { seed: Math.floor(Math.random() * Number.MAX_SAFE_INTEGER), steps: 20, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['4', 1] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'TavernHarness', images: ['8', 0] } },
  };
}

async function generateComfyImage(baseUrl, checkpoint, prompt, size, apiKey = '') {
  const [width, height] = size.split('*').map(Number);
  const queued = await fetch(comfyUrl(baseUrl, '/prompt'), {
    method: 'POST',
    headers: comfyHeaders(apiKey, true),
    body: JSON.stringify({ prompt: comfyWorkflow(prompt, checkpoint, width, height) }),
    signal: AbortSignal.timeout(30_000),
  });
  const queuedPayload = await queued.json().catch(() => null);
  if (!queued.ok || typeof queuedPayload?.prompt_id !== 'string') {
    const detail = queuedPayload?.error?.message ?? queuedPayload?.error ?? queuedPayload?.node_errors;
    throw new Error(detail ? `Comfy UI rejected the workflow: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : `Comfy UI returned HTTP ${queued.status}`);
  }

  const deadline = Date.now() + 180_000;
  let output;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const historyResponse = await fetch(comfyUrl(baseUrl, `/history/${encodeURIComponent(queuedPayload.prompt_id)}`), {
      headers: comfyHeaders(apiKey),
      signal: AbortSignal.timeout(10_000),
    });
    if (!historyResponse.ok) throw new Error(`Unable to read Comfy UI history (HTTP ${historyResponse.status})`);
    const history = await historyResponse.json();
    const entry = history?.[queuedPayload.prompt_id];
    if (entry?.status?.status_str === 'error') throw new Error('Comfy UI failed to execute the workflow');
    output = Object.values(entry?.outputs ?? {}).flatMap((node) => node?.images ?? [])[0];
    if (output?.filename) break;
  }
  if (!output?.filename) throw new Error('Timed out waiting for Comfy UI');

  const imageResponse = await fetch(comfyUrl(baseUrl, '/view', {
    filename: output.filename,
    subfolder: output.subfolder ?? '',
    type: output.type ?? 'output',
  }), {
    headers: comfyHeaders(apiKey),
    signal: AbortSignal.timeout(120_000),
  });
  if (!imageResponse.ok) throw new Error(`Unable to download generated image from Comfy UI (HTTP ${imageResponse.status})`);
  const image = Buffer.from(await imageResponse.arrayBuffer());
  return {
    dataUrl: `data:${imageResponse.headers.get('content-type')?.split(';')[0] || 'image/png'};base64,${image.toString('base64')}`,
    mimeType: imageResponse.headers.get('content-type')?.split(';')[0] || 'image/png',
    width,
    height,
  };
}

const server = createServer(async (req, res) => {
  if (!tokenMatches(req.headers['x-persistence-service-token'])) {
    json(res, 401, { ok: false, message: 'Unauthorized persistence service request' });
    return;
  }

  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    if (req.method === 'GET' && pathname === '/health') {
      json(res, 200, { ok: true, databasePath, lock: lockState(null) });
      return;
    }
    if (req.method !== 'POST') {
      json(res, 405, { ok: false, message: 'Method not allowed' });
      return;
    }

    const bodyLimit = pathname.startsWith('/records/') ? MAX_RECORD_BODY_BYTES : MAX_CONTROL_BODY_BYTES;
    const body = await readJson(req, bodyLimit);
    const clientId = typeof body.clientId === 'string' ? body.clientId : '';

    if (pathname === '/lock/status') {
      json(res, 200, { ok: true, lock: lockState(clientId) });
      return;
    }
    if (pathname === '/lock/acquire' || pathname === '/lock/takeover') {
      const existing = writeLock;
      if (!clientId || clientId.length > 255) {
        json(res, 400, { ok: false, message: 'A valid clientId is required' });
        return;
      }
      if (existing && existing.clientId !== clientId && pathname !== '/lock/takeover') {
        json(res, 423, { ok: false, message: 'Another browser currently holds the write lock', lock: lockState(clientId) });
        return;
      }
      setWriteLock({ clientId, leaseId: randomBytes(24).toString('base64url') });
      json(res, 200, { ok: true, leaseId: writeLock.leaseId, lock: lockState(clientId) });
      return;
    }
    if (pathname === '/startup/snapshot') {
      if (!clientId || clientId.length > 255) {
        json(res, 400, { ok: false, message: 'A valid clientId is required' });
        return;
      }
      if (!writeLock) setWriteLock({ clientId, leaseId: randomBytes(24).toString('base64url') });
      const collections = {
        settings: [],
        providers: [],
        voiceProviders: [],
        imageProviders: [],
        npcs: [],
        sessions: [],
        worldBooks: [],
        tools: [],
        achievementUnlocks: [],
      };
      for (const row of listStartupRecords.all()) {
        collections[row.collection].push({
          key: row.record_key,
          value: JSON.parse(row.value_json),
          updatedAt: row.updated_at,
        });
      }
      json(res, 200, { ok: true, lock: lockState(clientId), collections });
      return;
    }
    if (pathname === '/image/comfyui/models') {
      const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
      const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      const cloud = body.cloud === true;
      if (!baseUrl || (cloud && !apiKey)) {
        json(res, 400, { ok: false, message: baseUrl ? 'A Comfy Cloud API key is required' : 'A Comfy UI URL is required' });
        return;
      }
      try {
        const upstream = await fetch(comfyUrl(baseUrl, '/object_info/CheckpointLoaderSimple'), {
          headers: comfyHeaders(apiKey),
          signal: AbortSignal.timeout(15_000),
        });
        const payload = await upstream.json().catch(() => null);
        if (!upstream.ok) {
          json(res, 502, { ok: false, message: `Unable to load Comfy UI models (HTTP ${upstream.status})` });
          return;
        }
        const models = payload?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
        if (!Array.isArray(models)) {
          json(res, 502, { ok: false, message: 'Comfy UI returned an invalid checkpoint list' });
          return;
        }
        json(res, 200, { ok: true, models: models.filter((model) => typeof model === 'string' && model.trim()).map((model) => model.trim()) });
      } catch (error) {
        json(res, 502, { ok: false, message: error instanceof Error ? error.message : 'Unable to load Comfy UI models' });
      }
      return;
    }
    if (pathname === '/image/generate') {
      const providerId = Number(body.providerId);
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      const model = typeof body.model === 'string' ? body.model.trim() : '';
      const size = typeof body.size === 'string' ? body.size.trim() : '1024*1024';
      if (!Number.isInteger(providerId) || providerId <= 0 || !prompt || prompt.length > 10_000 || !model || !/^\d{2,5}\*\d{2,5}$/.test(size)) {
        json(res, 400, { ok: false, message: 'Invalid image generation request' });
        return;
      }
      const record = getRecord.get('imageProviders', String(providerId));
      if (!record) {
        json(res, 404, { ok: false, message: 'Image provider not found' });
        return;
      }
      const provider = JSON.parse(record.value_json);
      const apiKey = typeof provider.apiKey === 'string' ? provider.apiKey.trim() : '';
      if (!provider.isEnabled) {
        json(res, 400, { ok: false, message: 'Image provider is unavailable' });
        return;
      }
      if (provider.kind === 'comfyui' || provider.kind === 'comfyui-cloud') {
        const baseUrl = provider.kind === 'comfyui-cloud'
          ? COMFY_CLOUD_BASE_URL
          : (typeof provider.baseUrl === 'string' ? provider.baseUrl.trim() : '');
        const models = Array.isArray(provider.models)
          ? provider.models.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim())
          : (typeof provider.checkpoint === 'string' && provider.checkpoint.trim() ? [provider.checkpoint.trim()] : []);
        if (!baseUrl || (provider.kind === 'comfyui-cloud' && !apiKey) || !models.includes(model)) {
          json(res, 400, { ok: false, message: 'Comfy UI provider is unavailable or the selected model no longer exists' });
          return;
        }
        try {
          json(res, 200, { ok: true, ...await generateComfyImage(baseUrl, model, prompt, size, provider.kind === 'comfyui-cloud' ? apiKey : '') });
        } catch (error) {
          json(res, 502, { ok: false, message: error instanceof Error ? error.message : 'Comfy UI image generation failed' });
        }
        return;
      }
      if (provider.kind !== 'bailian-token-plan' || !apiKey) {
        json(res, 400, { ok: false, message: 'Image provider is unavailable' });
        return;
      }
      const upstream = await fetch('https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          input: { messages: [{ role: 'user', content: [{ text: prompt }] }] },
          parameters: { size },
        }),
        signal: AbortSignal.timeout(180_000),
      });
      const payload = await upstream.json().catch(() => null);
      if (!upstream.ok) {
        const upstreamMessage = payload?.message ?? payload?.error?.message ?? payload?.code;
        json(res, upstream.status, { ok: false, message: upstreamMessage ? `Image service error: ${upstreamMessage}` : `Image service returned HTTP ${upstream.status}` });
        return;
      }
      const imageUrl = payload?.output?.choices?.[0]?.message?.content?.[0]?.image;
      if (typeof imageUrl !== 'string' || !/^https?:\/\//i.test(imageUrl)) {
        json(res, 502, { ok: false, message: 'Image service did not return a valid image URL' });
        return;
      }
      const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(120_000) });
      if (!imageResponse.ok) {
        imageResponse.body?.cancel();
        json(res, 502, { ok: false, message: `Unable to download generated image (HTTP ${imageResponse.status})` });
        return;
      }
      const image = Buffer.from(await imageResponse.arrayBuffer());
      const mimeType = imageResponse.headers.get('content-type')?.split(';')[0] || 'image/png';
      json(res, 200, {
        ok: true,
        dataUrl: `data:${mimeType};base64,${image.toString('base64')}`,
        mimeType,
        width: payload?.usage?.width ?? null,
        height: payload?.usage?.height ?? null,
      });
      return;
    }
    if (pathname === '/voice/synthesize' || pathname === '/voice/preview') {
      const voiceId = typeof body.voiceId === 'string' ? body.voiceId : '';
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      let kind;
      let apiKey;
      if (pathname === '/voice/preview') {
        kind = body.kind;
        apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      } else {
        const providerId = Number(body.providerId);
        if (!Number.isInteger(providerId) || providerId <= 0) {
          json(res, 400, { ok: false, message: 'Invalid voice synthesis request' });
          return;
        }
        const record = getRecord.get('voiceProviders', String(providerId));
        if (!record) {
          json(res, 404, { ok: false, message: 'Voice provider not found' });
          return;
        }
        const provider = JSON.parse(record.value_json);
        if (!provider.isEnabled) {
          json(res, 400, { ok: false, message: 'Voice provider or voice is unavailable' });
          return;
        }
        kind = provider.kind;
        apiKey = typeof provider.apiKey === 'string' ? provider.apiKey.trim() : '';
      }
      const allowedVoices = kind === 'deepseek'
        ? new Set(['stella', 'tide'])
        : kind === 'bailian'
          ? new Set(['longanlingxin', 'longanlufeng'])
          : null;
      if (!allowedVoices || !apiKey || !allowedVoices.has(voiceId) || !text || text.length > 10_000) {
        json(res, 400, { ok: false, message: 'Voice provider or voice is unavailable' });
        return;
      }
      const endpoint = kind === 'deepseek'
        ? 'https://api.deepseek.com/v1/tools/tts'
        : 'https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
      const requestBody = kind === 'deepseek'
        ? { text, voice_id: voiceId, format: 'wav', filter_markdown: true }
        : { model: 'qwen-audio-3.0-tts-plus', input: { text, voice: voiceId, format: 'mp3', sample_rate: 22050 } };
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(120_000),
      });
      if (!upstream.ok) {
        const payload = await upstream.json().catch(() => null);
        upstream.body?.cancel();
        const upstreamMessage = payload?.message ?? payload?.error?.message ?? payload?.code;
        json(res, upstream.status, { ok: false, message: upstreamMessage ? `Voice service error: ${upstreamMessage}` : `Voice service returned HTTP ${upstream.status}` });
        return;
      }
      let audioResponse = upstream;
      if (kind === 'bailian') {
        const payload = await upstream.json();
        const rawAudioUrl = payload?.output?.audio?.url;
        const audioUrl = normalizeBailianAudioUrl(rawAudioUrl);
        if (!audioUrl) {
          const upstreamMessage = payload?.message ?? payload?.error?.message ?? payload?.code;
          json(res, 502, { ok: false, message: upstreamMessage ? `Bailian synthesis failed: ${upstreamMessage}` : 'Bailian did not return a valid audio URL' });
          return;
        }
        audioResponse = await fetch(audioUrl, { signal: AbortSignal.timeout(120_000) });
        if (!audioResponse.ok) {
          audioResponse.body?.cancel();
          json(res, 502, { ok: false, message: `Unable to download generated audio (HTTP ${audioResponse.status})` });
          return;
        }
      }
      const audio = Buffer.from(await audioResponse.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': audioResponse.headers.get('content-type') || (kind === 'deepseek' ? 'audio/wav' : 'audio/mpeg'),
        'Content-Length': String(audio.length),
        'Cache-Control': 'no-store',
      });
      res.end(audio);
      return;
    }
    if (!pathname.startsWith('/records/')) {
      json(res, 404, { ok: false, message: `Unknown persistence endpoint: ${pathname}` });
      return;
    }

    const collection = body.collection;
    if (!validCollection(collection)) {
      json(res, 400, { ok: false, message: `Invalid collection for ${pathname}` });
      return;
    }

    if (pathname === '/records/message-raw-log') {
      if (collection !== 'messages' || !validKey(body.key)) {
        json(res, 400, { ok: false, message: 'A valid message key is required' });
        return;
      }
      const record = getMessageRawLog.get(body.key);
      json(res, 200, {
        ok: true,
        rawLog: record ? {
          rawRequestBody: record.raw_request_body ?? null,
          rawResponseBody: record.raw_response_body ?? null,
        } : null,
      });
      return;
    }
    if (pathname === '/records/list' || pathname === '/records/list-by-field') {
      let rows;
      if (pathname === '/records/list-by-field') {
        const { field, value } = body;
        if (typeof field !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field)) {
          json(res, 400, { ok: false, message: 'Invalid record field' });
          return;
        }
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
          json(res, 400, { ok: false, message: 'Invalid record field value' });
          return;
        }
        rows = listRecordsByJsonField.all(collection, `$.${field}`, value);
      } else {
        rows = listRecords.all(collection);
      }
      const records = rows.map((row) => {
        const value = JSON.parse(row.value_json);
        // 原始请求与响应只在用户显式打开日志时按消息 id 获取，避免长会话重复传输大字段。
        if (collection === 'messages') {
          value.rawLogAvailable = Boolean(value.rawRequestBody || value.rawResponseBody);
          value.rawRequestBody = null;
          value.rawResponseBody = null;
        }
        return { key: row.record_key, value, updatedAt: row.updated_at };
      });
      json(res, 200, { ok: true, records });
      return;
    }
    if (pathname === '/records/get') {
      if (!validKey(body.key)) {
        json(res, 400, { ok: false, message: 'Invalid record key' });
        return;
      }
      const record = getRecord.get(collection, body.key);
      json(res, 200, {
        ok: true,
        record: record ? { key: body.key, value: JSON.parse(record.value_json), updatedAt: record.updated_at } : null,
      });
      return;
    }
    if (pathname === '/records/allocate-id') {
      requireWriter(clientId);
      json(res, 200, { ok: true, id: allocateNumericRecordId(collection) });
      return;
    }
    if (pathname === '/records/bulk-update') {
      if (!validBulkUpdates(body.updates)) {
        json(res, 400, { ok: false, message: 'Invalid record updates' });
        return;
      }
      requireWriter(clientId);
      bulkUpdateRecords(collection, body.updates);
      json(res, 200, { ok: true });
      return;
    }
    if (pathname === '/records/put') {
      if (!validKey(body.key)) {
        json(res, 400, { ok: false, message: 'Invalid record key' });
        return;
      }
      requireWriter(clientId);
      saveRecord(collection, body.key, body.value);
      json(res, 200, { ok: true });
      return;
    }
    if (pathname === '/records/delete') {
      if (!validKey(body.key)) {
        json(res, 400, { ok: false, message: 'Invalid record key' });
        return;
      }
      requireWriter(clientId);
      deleteRecord.run(collection, body.key);
      json(res, 200, { ok: true });
      return;
    }
    if (pathname === '/records/clear') {
      requireWriter(clientId);
      clearCollection.run(collection);
      json(res, 200, { ok: true });
      return;
    }

    json(res, 404, { ok: false, message: 'Unknown persistence endpoint' });
  } catch (error) {
    const status = typeof error?.status === 'number' ? error.status : 500;
    json(res, status, { ok: false, message: error instanceof Error ? error.message : 'Unexpected persistence service error' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[persistence-service] listening on 127.0.0.1:${PORT}; data: ${databasePath}`);
});

function shutdown() {
  database.close();
  server.close(() => process.exit(0));
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
