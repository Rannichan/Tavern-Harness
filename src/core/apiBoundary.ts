/**
 * 本地 API 的浏览器边界：只采信浏览器自己写入、页面脚本无法伪造的信号
 * （Host、Origin、Sec-Fetch-*、Content-Type）。
 *
 * 它挡住的是"别的站点直接打本机端口"和 DNS rebinding，不是身份认证：
 * 非浏览器客户端可以伪造这些头，真正的授权在持久化 / 沙箱服务的 service token。
 */

const PREVIEW_PREFIX = '/api-v2/preview/';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface BoundaryRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
}

export interface BoundaryResponse {
  writeHead(status: number, headers: Record<string, string>): unknown;
  end(body?: string): unknown;
}

export interface BoundaryOptions {
  /** TAVERN_ALLOWED_HOSTS 解析结果：自定义域名（不含端口、不含通配符） */
  allowedHosts: readonly string[];
  /** TAVERN_PREVIEW_CORS_ORIGIN 解析结果：允许跨源读取预览的单一来源 */
  previewOrigin: string | null;
}

export type BoundaryDecision =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

function deny(code: string, message: string): BoundaryDecision {
  return { ok: false, status: 403, code, message };
}

function header(req: BoundaryRequest, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** 主机名归一：小写、去端口、去 IPv6 方括号、去末尾的点。 */
function hostnameOf(hostPort: string): string {
  const value = hostPort.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end > 2 ? value.slice(1, end) : '';
  }
  const colon = value.indexOf(':');
  return (colon === -1 ? value : value.slice(0, colon)).replace(/\.$/, '');
}

/** host:port 归一，用于 Origin 与 Host 的逐字比对。 */
function normalizeHostPort(hostPort: string): string {
  return hostPort.trim().toLowerCase().replace(/\.(?=:|$)/, '');
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || (host.includes(':') && /^[0-9a-f:.%]+$/i.test(host));
}

/**
 * 主机白名单：回环名、任意 IP 字面量（本机与局域网地址），以及 TAVERN_ALLOWED_HOSTS
 * 里显式列出的域名。域名不在名单内直接拒绝，rebinding 无法把 Host 变成回环地址。
 */
export function parseAllowedHosts(raw: string | undefined): string[] {
  const hosts = (raw ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => /^[a-z0-9.[\]:-]+$/.test(entry))
    .map((entry) => hostnameOf(entry))
    .filter((host) => /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host));
  return [...new Set(hosts)];
}

export function isAllowedHost(hostHeader: string | undefined, allowedHosts: readonly string[]): boolean {
  if (!hostHeader) return false;
  const host = hostnameOf(hostHeader);
  if (!host) return false;
  return host === 'localhost'
    || host.endsWith('.localhost')
    || isIpLiteral(host)
    || allowedHosts.includes(host);
}

/** 只接受单个 http(s) 来源，通配符、路径、账号信息一律视为未配置。 */
export function parsePreviewOrigin(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function sameHost(origin: string, hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  try {
    return new URL(origin).host.toLowerCase() === normalizeHostPort(hostHeader);
  } catch {
    return false;
  }
}

function refererMatchesHost(referer: string | undefined, hostHeader: string | undefined): boolean {
  if (!referer || !hostHeader) return false;
  try {
    return new URL(referer).host.toLowerCase() === normalizeHostPort(hostHeader);
  } catch {
    return false;
  }
}

function matchesPreviewOrigin(req: BoundaryRequest, previewOrigin: string | null): boolean {
  if (!previewOrigin) return false;
  const origin = header(req, 'origin');
  if (origin) return origin === previewOrigin;
  const referer = header(req, 'referer');
  if (!referer) return false;
  try {
    return new URL(referer).origin === previewOrigin;
  } catch {
    return false;
  }
}

/**
 * 预览页面本身是 sandbox 出来的不透明来源，它加载自己的图片 / 样式 / 脚本时
 * 既没有 Referer，Fetch Metadata 也只能报 cross-site。这类 no-cors 子资源
 * 请求拿不到可读响应（没有 CORS 头就是一坨不透明字节），放行不会给外部站点
 * 读出预览内容的能力，但不放行的话技能写的 HTML 连自己的图片都显示不出来。
 */
const PREVIEW_SUBRESOURCE_DESTS = new Set([
  'image',
  'imageset',
  'style',
  'script',
  'font',
  'audio',
  'video',
  'track',
  'manifest',
]);

function isPreviewSubresource(req: BoundaryRequest): boolean {
  const mode = (header(req, 'sec-fetch-mode') ?? '').toLowerCase();
  const dest = (header(req, 'sec-fetch-dest') ?? '').toLowerCase();
  return mode === 'no-cors' && PREVIEW_SUBRESOURCE_DESTS.has(dest);
}

export function evaluateBoundary(req: BoundaryRequest, options: BoundaryOptions): BoundaryDecision {
  const path = (req.url ?? '').split('?')[0];
  const hostHeader = header(req, 'host');
  if (!isAllowedHost(hostHeader, options.allowedHosts)) {
    return deny('untrusted-host', 'Blocked: untrusted Host header');
  }

  const fetchSite = header(req, 'sec-fetch-site');
  const isPreview = path.startsWith(PREVIEW_PREFIX);

  // 预览默认只服务本来源：同源读取、地址栏直开，以及本应用页面（含 sandbox 里变为
  // opaque origin 的技能 HTML）加载的 /api-v2/preview 子资源。外部站点需显式配置来源。
  if (fetchSite === 'cross-site' || (isPreview && fetchSite === 'same-site')) {
    if (
      isPreview
      && (matchesPreviewOrigin(req, options.previewOrigin)
        || refererMatchesHost(header(req, 'referer'), hostHeader)
        || isPreviewSubresource(req))
    ) {
      return { ok: true };
    }
    return deny('cross-site', 'Blocked: cross-site request');
  }

  const method = (req.method ?? 'GET').toUpperCase();
  if (SAFE_METHODS.has(method)) return { ok: true };

  // 浏览器简单请求带不了 JSON，也不该用来改状态；跨站表单 CSRF 在这里终止。
  if (header(req, 'sec-fetch-mode') === 'no-cors') {
    return deny('simple-request', 'Blocked: state-changing request must be a CORS request');
  }

  const origin = header(req, 'origin');
  if (!origin) {
    // 无 Origin 的本机脚本按应用惯例提交 JSON；其他类型无法通过浏览器发起。
    return /^application\/json\b/i.test(header(req, 'content-type') ?? '')
      ? { ok: true }
      : deny('content-type', 'Blocked: requests without Origin must use application/json');
  }
  if (origin === 'null') return deny('opaque-origin', 'Blocked: opaque origin cannot access local APIs');
  return sameHost(origin, hostHeader)
    ? { ok: true }
    : deny('origin-mismatch', 'Blocked: Origin does not match this server');
}

/** 预览响应头：未配置来源时不发 CORS 头，同源读取无需它。 */
export function previewCorsHeaders(originHeader: string | undefined, previewOrigin: string | null): Record<string, string> {
  if (!previewOrigin) return {};
  const headers: Record<string, string> = { Vary: 'Origin' };
  if (originHeader && originHeader.trim() === previewOrigin) {
    headers['Access-Control-Allow-Origin'] = previewOrigin;
  }
  return headers;
}

/** /api、/api-v2、/api-v3 及预览都在边界之内。 */
const API_PATH = /^\/api(?:\/|-v\d+\/)/;

export function createApiBoundary(options: BoundaryOptions) {
  return (req: BoundaryRequest, res: BoundaryResponse, next: () => void): void => {
    if (!API_PATH.test((req.url ?? '').split('?')[0])) return next();
    const decision = evaluateBoundary(req, options);
    if (decision.ok) return next();
    res.writeHead(decision.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: false, code: decision.code, message: decision.message }));
  };
}
