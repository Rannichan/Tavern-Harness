/**
 * 本地 API 的浏览器边界：只采信浏览器自己写入、页面脚本无法伪造的信号
 * （Host、Origin、Sec-Fetch-*）。
 *
 * 它挡住的是"别的站点直接打本机端口"和 DNS rebinding，不是身份认证：
 * 非浏览器客户端可以伪造这些头，真正的授权在持久化 / 沙箱服务的 service token。
 */

const PREVIEW_PREFIX = '/api-v2/preview/';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const PREVIEW_READ_METHODS = new Set(['GET', 'HEAD']);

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
  if (/^\d+(?:\.\d+){3}$/.test(host)) {
    return host.split('.').every((part) => Number(part) <= 255);
  }
  if (!host.includes(':')) return false;
  try {
    new URL(`http://[${host.split('%', 1)[0]}]/`);
    return true;
  } catch {
    return false;
  }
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

function isAllowedHost(hostHeader: string | undefined, allowedHosts: readonly string[]): boolean {
  if (!hostHeader) return false;
  const host = hostnameOf(hostHeader);
  if (!host) return false;
  return host === 'localhost'
    || host.endsWith('.localhost')
    || isIpLiteral(host)
    || allowedHosts.includes(host);
}

function sameHost(origin: string, hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  try {
    return normalizeHostPort(new URL(origin).host) === normalizeHostPort(hostHeader);
  } catch {
    return false;
  }
}

export function evaluateBoundary(req: BoundaryRequest, options: BoundaryOptions): BoundaryDecision {
  const path = (req.url ?? '').split('?')[0];
  const hostHeader = header(req, 'host');
  if (!isAllowedHost(hostHeader, options.allowedHosts)) {
    return deny('untrusted-host', 'Blocked: untrusted Host header');
  }

  const fetchSite = header(req, 'sec-fetch-site');
  const isPreview = path.startsWith(PREVIEW_PREFIX);
  const method = (req.method ?? 'GET').toUpperCase();

  // sandbox 预览页是 opaque origin，其相对 fetch 也会被浏览器标记为 cross-site。
  // 预览只提供 GET/HEAD 文件读取，保持既有跨源读取能力；其他 API 仍严格拒绝 cross-site。
  if (isPreview && PREVIEW_READ_METHODS.has(method)) return { ok: true };

  if (fetchSite === 'cross-site') {
    return deny('cross-site', 'Blocked: cross-site request');
  }

  if (SAFE_METHODS.has(method)) return { ok: true };

  // 浏览器简单请求带不了 JSON，也不该用来改状态；跨站表单 CSRF 在这里终止。
  if (header(req, 'sec-fetch-mode') === 'no-cors') {
    return deny('simple-request', 'Blocked: state-changing request must be a CORS request');
  }

  const origin = header(req, 'origin');
  if (!origin) return deny('missing-origin', 'Blocked: state-changing request requires an Origin header');
  if (origin === 'null') return deny('opaque-origin', 'Blocked: opaque origin cannot access local APIs');
  return sameHost(origin, hostHeader)
    ? { ok: true }
    : deny('origin-mismatch', 'Blocked: Origin does not match this server');
}

/** sandbox 预览为 opaque origin；保留通配符 CORS 以支持同目录 fetch。 */
export function previewCorsHeaders(): Record<string, string> {
  return { 'Access-Control-Allow-Origin': '*' };
}

/** 以 /api/、/api-vN/ 或 /api-github/ 开头的路径（包括预览）都在边界之内。 */
const API_PATH = /^\/api(?:\/|-v\d+\/|-github\/)/;

export function createApiBoundary(options: BoundaryOptions) {
  return (req: BoundaryRequest, res: BoundaryResponse, next: () => void): void => {
    if (!API_PATH.test((req.url ?? '').split('?')[0])) return next();
    const decision = evaluateBoundary(req, options);
    if (decision.ok) return next();
    res.writeHead(decision.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: false, code: decision.code, message: decision.message }));
  };
}
