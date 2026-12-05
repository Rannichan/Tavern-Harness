/**
 * `/api/<host>/…` 同源代理的目标解析与头策略。
 *
 * 代理本身是功能：局域网 / 本机 LLM 服务不提供 CORS 头，浏览器只能借同源
 * 代理访问。所以这里**保留**私网目标，只拒绝明显不该被代理的地址
 * （链路本地、云元数据、组播），并用 DNS pinning 保证「校验的地址」就是
 * 「连接的地址」——否则攻击者域名可以先解析到公网、再重绑定到内网。
 *
 * 这里只做纯策略计算，不发起连接；vite.config.ts 负责真正的请求，
 * 两边共用同一份规则，tests/proxy-policy.test.mjs 直接验证这一份。
 */

export interface ProxyTarget {
  protocol: 'http:' | 'https:';
  /** 已去掉 IPv6 方括号 */
  hostname: string;
  port: number;
  /** 含 query，以 / 开头 */
  path: string;
}

export interface PinnedAddress {
  address: string;
  family: number;
}

export type ProxyResolution =
  | { ok: true; addresses: readonly PinnedAddress[] }
  | { ok: false; status: number; code: string; message: string };

const DEFAULT_PORTS: Record<string, number> = { 'http:': 80, 'https:': 443 };

/** 永远不代理的请求头：凭据、来源标记与逐跳头。Authorization 保留，网关需要它。 */
const DROPPED_REQUEST_HEADERS = new Set([
  'cookie',
  'origin',
  'referer',
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'upgrade',
  'transfer-encoding',
  'x-command-service-token',
  'x-command-approval-token',
  'x-persistence-service-token',
]);

/** 前缀匹配的请求头：浏览器的 Fetch Metadata 与上游转发标记对目标服务没有意义。 */
const DROPPED_REQUEST_PREFIXES = ['sec-', 'proxy-', 'x-forwarded-'];

/** 不往应用来源写的响应头：上游 set-cookie 会污染本应用的同源 Cookie。 */
const DROPPED_RESPONSE_HEADERS = new Set([
  'set-cookie',
  'set-cookie2',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'te',
  'trailer',
  'upgrade',
  'transfer-encoding',
]);

/**
 * 解析 `/api/<host>/<path>` 与 `/api/https/<host>/<path>`。
 * 用 WHATWG URL 兜住端口越界、IPv6 字面量、非法字符这些手写拆分容易漏掉的情况，
 * 解析失败返回 null（调用方回 400，而不是让异常冒泡成进程崩溃）。
 */
export function parseProxyTarget(requestUrl: string): ProxyTarget | null {
  const match = /^\/api\/([^/]+)(\/[^?]*)?(\?.*)?$/.exec(requestUrl);
  if (!match) return null;
  const [, rawHost, rest = '', query = ''] = match;
  const candidate = rawHost === 'https'
    ? `https://${rest.slice(1)}${query}`
    : `http://${rawHost}${rest}${query}`;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  const hostname = url.hostname.replace(/^\[/, '').replace(/\]$/, '');
  if (!hostname) return null;
  const port = url.port ? Number(url.port) : DEFAULT_PORTS[url.protocol];
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { protocol: url.protocol, hostname, port, path: `${url.pathname}${url.search}` };
}

function ipv4Octets(value: string): number[] | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  return octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255) ? octets : null;
}

/** 展开成 8 个 16 位组，兼容 `::` 省略与尾部 IPv4 写法；无法解析返回 null。 */
function ipv6Groups(value: string): number[] | null {
  let address = value.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);
  if (!address.includes(':')) return null;

  const lastColon = address.lastIndexOf(':');
  const tail = address.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = ipv4Octets(tail);
    if (!octets) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    address = `${address.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = address.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(':') : []);
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(Math.max(missing, 0)).fill('0'), ...rest];
  const numbers = groups.map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : Number.NaN));
  return numbers.every((number) => Number.isInteger(number)) ? numbers : null;
}

function isBlockedIpv4(octets: number[]): boolean {
  const [a, b, c, d] = octets;
  if (a === 0) return true; // 0.0.0.0/8：本网络，永远不是合法目标
  if (a === 169 && b === 254) return true; // 链路本地，含 169.254.169.254 云元数据
  if (a === 100 && b === 100 && c === 100 && d === 200) return true; // 阿里云元数据
  return a >= 224; // 组播与保留段
}

/**
 * 拒绝链路本地、云元数据、组播与无法解析的地址。
 * 私网（10/8、172.16/12、192.168/16、127/8、CGNAT、IPv6 ULA）保留：
 * 局域网 LLM 服务正是这个代理存在的理由。
 */
export function isBlockedAddress(value: string): boolean {
  const ipv4 = ipv4Octets(value);
  if (ipv4) return isBlockedIpv4(ipv4);

  const groups = ipv6Groups(value);
  if (!groups) return true;
  if (groups.every((group) => group === 0)) return true; // ::
  if (groups[0] === 0xfd00 && groups[1] === 0x0ec2 && groups[2] === 0 && groups[3] === 0) return true; // fd00:ec2::/64
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // 链路本地
  if ((groups[0] & 0xff00) === 0xff00) return true; // 组播
  const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (mapped) {
    return isBlockedIpv4([groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff]);
  }
  return false;
}

/**
 * 校验 DNS 解析结果：任何一个地址落在禁止段就整体拒绝。
 * 连接只能使用返回的地址列表，域名重绑定拿不到「校验时是公网、连接时是内网」的窗口。
 */
export function validatePinnedAddresses(addresses: readonly PinnedAddress[]): ProxyResolution {
  if (addresses.length === 0) {
    return { ok: false, status: 502, code: 'dns-empty', message: 'Proxy target did not resolve to any address' };
  }
  const blocked = addresses.find((entry) => isBlockedAddress(entry.address));
  if (blocked) {
    return {
      ok: false,
      status: 403,
      code: 'blocked-address',
      message: `Blocked: ${blocked.address} is a link-local or metadata address`,
    };
  }
  return {
    ok: true,
    addresses: addresses.map(({ address, family }) => ({ address, family })),
  };
}

function hostHeaderOf(target: ProxyTarget): string {
  const host = target.hostname.includes(':') ? `[${target.hostname}]` : target.hostname;
  return target.port === DEFAULT_PORTS[target.protocol] ? host : `${host}:${target.port}`;
}

/** 转发给目标服务之前的请求头：去掉凭据泄露面与逐跳头，Host 改成目标主机。 */
export function proxyRequestHeaders(
  source: Record<string, string | string[] | undefined>,
  target: ProxyTarget,
): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (DROPPED_REQUEST_HEADERS.has(lower)) continue;
    if (DROPPED_REQUEST_PREFIXES.some((prefix) => lower.startsWith(prefix))) continue;
    headers[lower] = value;
  }
  headers.host = hostHeaderOf(target);
  return headers;
}

/** 回写给浏览器之前的响应头：上游不能借代理往本应用写 Cookie。 */
export function proxyResponseHeaders(
  source: Record<string, string | string[] | undefined>,
): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) continue;
    headers[name] = value;
  }
  return headers;
}

export interface ProxyRequestOptions {
  protocol: 'http:' | 'https:';
  hostname: string;
  port: number;
  path: string;
  method: string | undefined;
  headers: Record<string, string | string[]>;
  servername?: string;
  autoSelectFamily: true;
  /**
   * Node 的 `net.connect` 在开启地址族自动选择时按 `all: true` 调用并尝试完整列表；
   * 其余调用形态返回第一项。两种形态都只能使用首次解析并验证的地址。
   */
  lookup: (
    hostname: string,
    options: { all?: boolean } | undefined,
    callback: (error: Error | null, address?: string | PinnedAddress[], family?: number) => void,
  ) => void;
}

/**
 * 组装发往目标的请求参数。hostname 保留域名（TLS 证书与 SNI 按域名校验），
 * 实际连接由 `lookup` 固定到已校验的地址。
 */
export function buildRequestOptions(
  target: ProxyTarget,
  addresses: readonly PinnedAddress[],
  method: string | undefined,
  headers: Record<string, string | string[]>,
): ProxyRequestOptions {
  if (addresses.length === 0) throw new Error('At least one validated proxy address is required');
  const pinned = addresses.map(({ address, family }) => ({ address, family }));
  const options: ProxyRequestOptions = {
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port,
    path: target.path,
    method,
    headers,
    autoSelectFamily: true,
    lookup: (_hostname, options, callback) => {
      if (options?.all) {
        callback(null, pinned);
        return;
      }
      callback(null, pinned[0].address, pinned[0].family);
    },
  };
  if (target.protocol === 'https:' && !target.hostname.includes(':')) options.servername = target.hostname;
  return options;
}
