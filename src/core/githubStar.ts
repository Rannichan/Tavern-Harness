import { useSyncExternalStore } from 'react';
import {
  GITHUB_DEVICE_CODE_PATH,
  GITHUB_DEVICE_TOKEN_PATH,
  normalizeDeviceCodeGrant,
  normalizeDeviceTokenResult,
  type DeviceCodeGrant,
  type DeviceTokenResult,
} from './githubDeviceFlow.ts';

// ============================================================
// GitHub 点亮星星解锁记录
// - 只有蓄力破甲需要解锁；普通发送不受影响
// - 访问令牌只保存在内存里，绝不落盘；仅记录「已点亮」的用户名与时间
// - 交互式引导里的蓄力破甲演示不经过这里（见 ChatInput / ManualChapterFourGuide）
// ============================================================

export const GITHUB_REPO_OWNER = 'Rannichan';
export const GITHUB_REPO_NAME = 'Tavern-Harness';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`;

const API_BASE = 'https://api.github.com';
const STORAGE_KEY = 'tavern-harness:github-star-unlock';
const REQUEST_TIMEOUT_MS = 15_000;

export interface GithubStarUnlock {
  username: string;
  starredAt: number;
}

export class GithubApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'GithubApiError';
    this.status = status;
  }
}

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: GithubStarUnlock | null = null;
/** 存储不可用（隐私模式）时的会话内兜底，避免点亮后仍被判为未解锁。 */
let memoryUnlock: GithubStarUnlock | null = null;

function readRaw(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function parseUnlock(raw: string | null): GithubStarUnlock | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { username, starredAt } = parsed as Record<string, unknown>;
    if (typeof username !== 'string' || !username.trim()) return null;
    if (typeof starredAt !== 'number' || !Number.isFinite(starredAt)) return null;
    return { username, starredAt };
  } catch {
    return null;
  }
}

/** 读取已记录的点亮状态；localStorage 损坏时按未点亮处理。 */
export function githubStarUnlock(): GithubStarUnlock | null {
  if (memoryUnlock) return memoryUnlock;
  const raw = readRaw();
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  cached = parseUnlock(raw);
  return cached;
}

export function isGithubStarUnlocked(): boolean {
  return githubStarUnlock() !== null;
}

export function markGithubStarUnlocked(username: string): void {
  const record: GithubStarUnlock = { username: username.trim() || 'GitHub', starredAt: Date.now() };
  const raw = JSON.stringify(record);
  try {
    localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // 写入失败（隐私模式）：只在本次会话内记住，避免界面卡在未解锁状态
    memoryUnlock = record;
  }
  cachedRaw = raw;
  cached = record;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) listeners.forEach((listener) => listener());
  });
}

export function useGithubStarUnlock(): GithubStarUnlock | null {
  return useSyncExternalStore(subscribe, githubStarUnlock, () => null);
}

// ------------------------------------------------------------
// 设备授权（登录）
// ------------------------------------------------------------

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export async function requestDeviceCode(): Promise<DeviceCodeGrant> {
  let response: Response;
  try {
    response = await fetch(GITHUB_DEVICE_CODE_PATH, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new GithubApiError(error instanceof Error ? error.message : String(error), 0);
  }
  const grant = normalizeDeviceCodeGrant(await readJson(response));
  if (!grant) {
    throw new GithubApiError(`device code request failed (${response.status})`, response.status);
  }
  return grant;
}

export async function pollDeviceToken(deviceCode: string): Promise<DeviceTokenResult> {
  let response: Response;
  try {
    response = await fetch(GITHUB_DEVICE_TOKEN_PATH, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_code: deviceCode }),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new GithubApiError(error instanceof Error ? error.message : String(error), 0);
  }
  return normalizeDeviceTokenResult(await readJson(response));
}

// ------------------------------------------------------------
// 用户信息 / 星星状态（api.github.com 支持浏览器 CORS）
// ------------------------------------------------------------

async function githubApi(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...init.headers,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new GithubApiError(error instanceof Error ? error.message : String(error), 0);
  }
  return response;
}

async function requireOk(response: Response, action: string): Promise<Response> {
  if (response.ok) return response;
  let detail = '';
  try {
    const body: unknown = await response.json();
    if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).message === 'string') {
      detail = (body as Record<string, unknown>).message as string;
    }
  } catch {
    /* 非 JSON 错误响应时只保留状态码 */
  }
  throw new GithubApiError(detail || `${action} failed (${response.status})`, response.status);
}

export async function fetchGithubLogin(token: string): Promise<string> {
  const response = await requireOk(await githubApi('/user', token), 'loading GitHub user');
  const body = await readJson(response);
  const login = body && typeof body === 'object' ? (body as Record<string, unknown>).login : null;
  if (typeof login !== 'string' || !login) throw new GithubApiError('GitHub user has no login', response.status);
  return login;
}

/** GET /user/starred/... ：204 = 已点亮，404 = 未点亮，其余状态码抛错。 */
export async function isRepoStarred(token: string): Promise<boolean> {
  const response = await githubApi(`/user/starred/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`, token);
  if (response.status === 204) return true;
  if (response.status === 404) return false;
  throw await errorFromResponse(response, 'checking star');
}

/** PUT /user/starred/... ：为用户点亮本仓库的星星。 */
export async function starRepository(token: string): Promise<void> {
  const response = await githubApi(`/user/starred/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`, token, {
    method: 'PUT',
  });
  if (response.status === 204) return;
  throw await errorFromResponse(response, 'starring repository');
}

async function errorFromResponse(response: Response, action: string): Promise<GithubApiError> {
  let detail = '';
  try {
    const body: unknown = await response.json();
    if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).message === 'string') {
      detail = (body as Record<string, unknown>).message as string;
    }
  } catch {
    /* ignore */
  }
  return new GithubApiError(detail || `${action} failed (${response.status})`, response.status);
}
