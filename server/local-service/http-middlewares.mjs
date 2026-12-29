/**
 * 不持有子进程的 HTTP 中间件集合：
 * - 局域网地址查询（二维码用）
 * - GitHub Device Flow 代理
 * - OpenAI 兼容服务的 CORS 同源代理
 * - 工作区文件预览
 *
 * 每个工厂都返回 (req, res, next) 形式的标准中间件，Vite 开发/预览服务器与
 * 独立的本地服务入口（server/local-server.mjs）共用同一份实现。
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { extname } from 'node:path';
import { networkInterfaces } from 'node:os';
import { previewCorsHeaders } from './api-boundary.mjs';
import {
  GITHUB_DEVICE_CODE_PATH,
  GITHUB_DEVICE_TOKEN_MAX_BYTES,
  GITHUB_DEVICE_TOKEN_PATH,
  deviceCodeForm,
  deviceTokenForm,
  parseDeviceCodePayload,
} from './github-device-flow.mjs';
import {
  buildRequestOptions,
  parseProxyTarget,
  proxyRequestHeaders,
  proxyResponseHeaders,
  validatePinnedAddresses,
} from './proxy-policy.mjs';
import { injectTavernDisplayBridge } from './display-bridge-script.mjs';

export function createLanAddressMiddleware() {
  return (req, res, next) => {
    if (req.method !== 'GET' || (req.url ?? '').split('?')[0] !== '/api-v2/lan-address') return next();
    const host = req.headers.host || '';
    const port = host.split(':').at(-1);
    const address = Object.values(networkInterfaces())
      .flat()
      .find((network) => network?.family === 'IPv4' && !network.internal)?.address;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ url: address && port ? `http://${address}:${port}/` : null }));
  };
}

/**
 * GitHub App 设备授权代理：github.com 的 /login/device/code 与 /login/oauth/access_token
 * 不返回 CORS 头，浏览器无法直连，因此由本机中间件代发。
 * 只允许这两个固定上游端点，client_id 与 grant_type 由服务端注入，不能当作任意转发代理用。
 */
export function createGithubOAuthProxyMiddleware(version) {
  const forwardForm = (res, upstreamPath, form, label) => {
    const request = https.request(
      {
        hostname: 'github.com',
        path: upstreamPath,
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(form),
          'User-Agent': `TavernHarness/${version}`,
        },
      },
      (upstream) => {
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        upstream.on('data', (chunk) => {
          if (tooLarge) return;
          if (size + chunk.length > 64 * 1024) {
            tooLarge = true;
            request.destroy(new Error('GitHub response exceeded 64 KiB'));
            return;
          }
          chunks.push(chunk);
          size += chunk.length;
        });
        upstream.on('end', () => {
          if (tooLarge || res.headersSent) return;
          res.writeHead(upstream.statusCode ?? 502, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(Buffer.concat(chunks).toString('utf8') || JSON.stringify({ error: 'empty_upstream_response' }));
        });
      }
    );
    request.setTimeout(15_000, () => request.destroy(new Error('GitHub request timed out')));
    request.once('error', (error) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'github_unreachable', message: `${label} error: ${error.message}` }));
    });
    request.end(form);
  };

  const reject = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  return (req, res, next) => {
    const pathname = (req.url ?? '').split('?')[0];
    if (pathname !== GITHUB_DEVICE_CODE_PATH && pathname !== GITHUB_DEVICE_TOKEN_PATH) return next();
    if (req.method !== 'POST') return reject(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });

    if (pathname === GITHUB_DEVICE_CODE_PATH) {
      forwardForm(res, '/login/device/code', deviceCodeForm(), 'device code');
      return;
    }

    let body = '';
    let tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (body.length > GITHUB_DEVICE_TOKEN_MAX_BYTES) tooLarge = true;
    });
    req.once('error', () => {
      if (!res.headersSent) reject(res, 400, { error: 'invalid_request' });
    });
    req.once('end', () => {
      if (tooLarge) return reject(res, 413, { error: 'payload_too_large' });
      let payload = null;
      try {
        payload = JSON.parse(body);
      } catch {
        return reject(res, 400, { error: 'invalid_request' });
      }
      const deviceCode = parseDeviceCodePayload(payload);
      if (!deviceCode) return reject(res, 400, { error: 'invalid_device_code' });
      forwardForm(res, '/login/oauth/access_token', deviceTokenForm(deviceCode), 'device token');
    });
  };
}

/**
 * CORS 转发中间件：为本地及外部 HTTPS OpenAI 兼容服务提供同源代理。
 * Base URL 填 http://localhost:5173/api/192.168.50.175:8788/ 即可；
 * HTTPS 目标格式为 /api/https/<host>/，例如：
 * http://localhost:5173/api/https/ark.cn-beijing.volces.com/api/v3。
 * /api/<host>/ 之后的路径（含 query）原样转发到目标服务。
 *
 * 目标是用户自己的推理服务，所以私网地址仍然放行（这是代理存在的理由）；
 * 解析与校验规则在 ./proxy-policy.mjs，DNS 只解析一次并固定到校验过的
 * 地址，域名重绑定拿不到「校验时公网、连接时内网」的窗口。
 */
export function createCorsProxyMiddleware() {
  return (req, res, next) => {
    const url = req.url || '';
    if (!url.startsWith('/api/')) return next();
    const target = parseProxyTarget(url);
    if (!target) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'invalid-proxy-target', message: 'Invalid proxy target' }));
      return;
    }
    void (async () => {
      let resolution;
      const literal = net.isIP(target.hostname);
      if (literal) {
        resolution = validatePinnedAddresses([{ address: target.hostname, family: literal }]);
      } else {
        try {
          resolution = validatePinnedAddresses(await lookup(target.hostname, { all: true }));
        } catch {
          resolution = { ok: false, status: 502, code: 'dns-failed', message: `Cannot resolve ${target.hostname}` };
        }
      }
      if (!resolution.ok) {
        res.writeHead(resolution.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: resolution.code, message: resolution.message }));
        return;
      }
      const mod = target.protocol === 'https:' ? https : http;
      const proxyReq = mod.request(
        buildRequestOptions(target, resolution.addresses, req.method, proxyRequestHeaders(req.headers, target)),
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyResponseHeaders(proxyRes.headers));
          proxyRes.pipe(res);
        },
      );
      proxyReq.on('error', (error) => {
        if (res.destroyed || res.writableEnded) return;
        if (res.headersSent) {
          res.destroy(error);
          return;
        }
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end(`proxy error: ${error.message}`);
      });
      req.pipe(proxyReq);
    })();
  };
}

const PREVIEW_PATH_PREFIX = '/api-v2/preview/';
const PREVIEW_MIME_TYPES = {
  '.avif': 'image/avif', '.bmp': 'image/bmp', '.css': 'text/css; charset=utf-8', '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8', '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.webp': 'image/webp', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.xml': 'application/xml; charset=utf-8',
};

function previewMimeType(path) {
  return PREVIEW_MIME_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

function isPreviewPath(path) {
  return Boolean(path) && !path.startsWith('/') && !path.split('/').some((segment) => segment === '.' || segment === '..' || !segment);
}

/**
 * 工作区 HTML/图片等文件的安全预览。previewFile 由 sandbox-proxy 提供：
 * (session, path) => Promise<Buffer | null>。
 */
export function createWorkspacePreviewMiddleware(previewFile) {
  return (req, res, next) => {
    if (req.method !== 'GET' || !req.url?.startsWith(PREVIEW_PATH_PREFIX)) return next();
    const parsed = new URL(req.url, 'http://preview.local');
    const encodedPreviewPath = parsed.pathname.slice(PREVIEW_PATH_PREFIX.length);
    const [encodedSession, ...pathParts] = encodedPreviewPath.split('/');
    let session;
    let path;
    try {
      session = decodeURIComponent(encodedSession ?? '');
      path = pathParts.map(decodeURIComponent).join('/');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Invalid preview path');
      return;
    }
    if (!/^[a-z0-9_.-]+$/i.test(session) || !isPreviewPath(path)) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Invalid preview request');
      return;
    }
    void previewFile(session, path).then((content) => {
      if (content == null) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Preview file not found');
        return;
      }
      const responseContent = /\.html?$/i.test(path)
        ? Buffer.from(injectTavernDisplayBridge(content.toString('utf8')), 'utf8')
        : content;
      res.writeHead(200, {
        'Content-Type': previewMimeType(path),
        'Content-Length': responseContent.byteLength,
        'Cache-Control': 'no-store',
        ...previewCorsHeaders(),
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(responseContent);
    }).catch(() => {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Preview file not found');
    });
  };
}
