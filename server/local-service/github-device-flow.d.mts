// 类型声明：实现位于同目录的 github-device-flow.mjs（服务端与浏览器共用的纯函数）。

/** 浏览器调用的本机代理路径（与 GitHub 上游端点一一对应）。 */
export const GITHUB_DEVICE_CODE_PATH: string;
export const GITHUB_DEVICE_TOKEN_PATH: string;

/** GitHub App 的 Client ID（不是 Client Secret，可安全公开）。 */
export const GITHUB_OAUTH_CLIENT_ID: string;

/** 轮询请求体上限：只允许携带一个 device_code。 */
export const GITHUB_DEVICE_TOKEN_MAX_BYTES: number;

export interface DeviceCodeGrant {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type DeviceTokenResult =
  | { status: 'authorized'; token: string }
  | { status: 'pending' }
  | { status: 'slow_down'; interval: number }
  | { status: 'denied' }
  | { status: 'expired' }
  | { status: 'error'; message: string };

export function parseDeviceCodePayload(value: unknown): string | null;
export function deviceCodeForm(): string;
export function deviceTokenForm(deviceCode: string): string;
export function normalizeDeviceCodeGrant(value: unknown): DeviceCodeGrant | null;
export function normalizeDeviceTokenResult(value: unknown): DeviceTokenResult;
