// ============================================================
// GitHub App 设备授权流（OAuth 2.0 Device Flow）共用逻辑
// - github.com 的设备授权端点不返回 CORS 头，浏览器无法直连；
//   页面只请求本机的 /api-github/device/* 代理（见 vite.config.ts）
// - 这里只放纯函数（请求体构造 / 响应归一化），便于单元测试
// ============================================================

/** 浏览器调用的本机代理路径（与 GitHub 上游端点一一对应）。 */
export const GITHUB_DEVICE_CODE_PATH = '/api-github/device/code';
export const GITHUB_DEVICE_TOKEN_PATH = '/api-github/device/token';

/** GitHub App 的 Client ID（不是 Client Secret，可安全公开）。 */
export const GITHUB_OAUTH_CLIENT_ID = 'Iv23liibj10PfAo63n5R';

/** 轮询请求体上限：只允许携带一个 device_code。 */
export const GITHUB_DEVICE_TOKEN_MAX_BYTES = 2 * 1024;

const DEVICE_CODE_PATTERN = /^[A-Za-z0-9]{20,128}$/;
const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 设备码只接受字母数字（GitHub 当前是 40 位十六进制），拒绝任意内容被转发。 */
export function parseDeviceCodePayload(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const code = value.device_code;
  return typeof code === 'string' && DEVICE_CODE_PATTERN.test(code) ? code : null;
}

/** 上游设备码请求体；client_id 由服务端固定注入，客户端无法指定。 */
export function deviceCodeForm(): string {
  return new URLSearchParams({ client_id: GITHUB_OAUTH_CLIENT_ID }).toString();
}

export function deviceTokenForm(deviceCode: string): string {
  return new URLSearchParams({
    client_id: GITHUB_OAUTH_CLIENT_ID,
    device_code: deviceCode,
    grant_type: DEVICE_GRANT_TYPE,
  }).toString();
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function normalizeDeviceCodeGrant(value: unknown): DeviceCodeGrant | null {
  if (!isRecord(value)) return null;
  const { device_code, user_code, verification_uri, expires_in, interval } = value;
  if (typeof device_code !== 'string' || typeof user_code !== 'string' || typeof verification_uri !== 'string') return null;
  if (!DEVICE_CODE_PATTERN.test(device_code) || !user_code.trim() || !/^https:\/\//.test(verification_uri)) return null;
  return {
    deviceCode: device_code,
    userCode: user_code,
    verificationUri: verification_uri,
    expiresIn: positiveInt(expires_in, 900),
    interval: positiveInt(interval, 5),
  };
}

export function normalizeDeviceTokenResult(value: unknown): DeviceTokenResult {
  if (!isRecord(value)) return { status: 'error', message: 'invalid_response' };
  if (typeof value.access_token === 'string' && value.access_token) {
    return { status: 'authorized', token: value.access_token };
  }
  const code = typeof value.error === 'string' ? value.error : '';
  const description = typeof value.error_description === 'string' ? value.error_description : '';
  switch (code) {
    case 'authorization_pending':
      return { status: 'pending' };
    case 'slow_down':
      return { status: 'slow_down', interval: positiveInt(value.interval, 10) };
    case 'access_denied':
      return { status: 'denied' };
    case 'expired_token':
      return { status: 'expired' };
    default:
      return { status: 'error', message: description || code || 'unknown_error' };
  }
}
