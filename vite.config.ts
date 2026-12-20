import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lookup } from 'node:dns/promises';
import { injectTavernDisplayBridge } from './src/core/displayBridgeScript';
import { createApiBoundary, parseAllowedHosts, previewCorsHeaders, type BoundaryOptions } from './src/core/apiBoundary';
import {
  GITHUB_DEVICE_CODE_PATH,
  GITHUB_DEVICE_TOKEN_MAX_BYTES,
  GITHUB_DEVICE_TOKEN_PATH,
  deviceCodeForm,
  deviceTokenForm,
  parseDeviceCodePayload,
} from './src/core/githubDeviceFlow';
import {
  buildRequestOptions,
  parseProxyTarget,
  proxyRequestHeaders,
  proxyResponseHeaders,
  validatePinnedAddresses,
  type ProxyResolution,
} from './src/core/proxyPolicy';

const projectRoot = dirname(fileURLToPath(import.meta.url));
process.env.TAVERN_HARNESS_PROJECT_DIR ||= process.cwd();

/** 边界配置在启动时解析一次；环境变量改动后需要重启服务。 */
const boundaryOptions: BoundaryOptions = {
  allowedHosts: parseAllowedHosts(process.env.TAVERN_ALLOWED_HOSTS),
};

// 运行时版本号只在构建时从 package.json 注入，避免应用读文件或请求 npm registry
const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')) as { version: string };

/**
 * 子进程统一登记：持久化服务、沙箱服务共用同一个进程退出监听。
 * 以前每次 spawn 都 process.once('exit', ...)，子进程反复拉起时监听器只增不减，
 * 累计 11 个就会触发 MaxListenersExceededWarning（持久化服务启动失败时尤其明显）。
 */
interface ChildProcessRegistry {
  children: Set<ChildProcess>;
  exitHookInstalled: boolean;
}

const globalWithChildRegistry = globalThis as typeof globalThis & {
  __tavernChildRegistry?: ChildProcessRegistry;
};
const childRegistry = (globalWithChildRegistry.__tavernChildRegistry ??= {
  children: new Set<ChildProcess>(),
  exitHookInstalled: false,
});

function trackChildProcess(child: ChildProcess): void {
  childRegistry.children.add(child);
  child.once('exit', () => childRegistry.children.delete(child));
  if (childRegistry.exitHookInstalled) return;
  childRegistry.exitHookInstalled = true;
  process.once('exit', () => {
    for (const tracked of childRegistry.children) {
      try {
        tracked.kill();
      } catch {
        /* ignore */
      }
    }
  });
}

/**
 * 浏览器边界：所有 /api* 请求先过 Host / Origin / Fetch Metadata 检查。
 * 规则实现在 src/core/apiBoundary.ts，与 tests/api-boundary.test.mjs 共用同一份代码。
 */
function apiBoundaryPlugin(): Plugin {
  const registerMiddleware = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use(createApiBoundary(boundaryOptions));
  };
  return {
    name: 'api-boundary',
    configureServer: registerMiddleware,
    configurePreviewServer: registerMiddleware,
  };
}

function isLoopbackRequest(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function lanAddressPlugin(): Plugin {
  const registerMiddleware = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use('/api-v2/lan-address', (req: IncomingMessage, res: ServerResponse, next) => {
      if (req.method !== 'GET') return next();
      const host = req.headers.host || '';
      const port = host.split(':').at(-1);
      const address = Object.values(networkInterfaces())
        .flat()
        .find((network) => network?.family === 'IPv4' && !network.internal)?.address;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ url: address && port ? `http://${address}:${port}/` : null }));
    });
  };

  return {
    name: 'lan-address',
    configureServer: registerMiddleware,
    configurePreviewServer: registerMiddleware,
  };
}

/**
 * GitHub App 设备授权代理：github.com 的 /login/device/code 与 /login/oauth/access_token
 * 不返回 CORS 头，浏览器无法直连，因此由本机中间件代发。
 * 只允许这两个固定上游端点，client_id 与 grant_type 由服务端注入，不能当作任意转发代理用。
 */
function githubOAuthProxyPlugin(): Plugin {
  const forwardForm = (res: ServerResponse, upstreamPath: string, form: string, label: string) => {
    const request = https.request(
      {
        hostname: 'github.com',
        path: upstreamPath,
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(form),
          'User-Agent': `TavernHarness/${pkg.version}`,
        },
      },
      (upstream) => {
        const chunks: Buffer[] = [];
        let size = 0;
        upstream.on('data', (chunk: Buffer) => {
          if (size >= 64 * 1024) return;
          chunks.push(chunk);
          size += chunk.length;
        });
        upstream.on('end', () => {
          if (res.headersSent) return;
          res.writeHead(upstream.statusCode ?? 502, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(Buffer.concat(chunks).toString('utf8') || JSON.stringify({ error: 'empty_upstream_response' }));
        });
      }
    );
    request.setTimeout(15_000, () => request.destroy(new Error('GitHub request timed out')));
    request.once('error', (error: Error) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'github_unreachable', message: `${label} error: ${error.message}` }));
    });
    request.end(form);
  };

  const reject = (res: ServerResponse, status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  const registerMiddleware = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use((req: IncomingMessage, res: ServerResponse, next) => {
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
      req.on('data', (chunk: string) => {
        if (tooLarge) return;
        body += chunk;
        if (body.length > GITHUB_DEVICE_TOKEN_MAX_BYTES) tooLarge = true;
      });
      req.once('error', () => {
        if (!res.headersSent) reject(res, 400, { error: 'invalid_request' });
      });
      req.once('end', () => {
        if (tooLarge) return reject(res, 413, { error: 'payload_too_large' });
        let payload: unknown = null;
        try {
          payload = JSON.parse(body);
        } catch {
          return reject(res, 400, { error: 'invalid_request' });
        }
        const deviceCode = parseDeviceCodePayload(payload);
        if (!deviceCode) return reject(res, 400, { error: 'invalid_device_code' });
        forwardForm(res, '/login/oauth/access_token', deviceTokenForm(deviceCode), 'device token');
      });
    });
  };

  return {
    name: 'github-oauth-proxy',
    configureServer: registerMiddleware,
    configurePreviewServer: registerMiddleware,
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
 * 解析与校验规则在 src/core/proxyPolicy.ts，DNS 只解析一次并固定到校验过的
 * 地址，域名重绑定拿不到「校验时公网、连接时内网」的窗口。
 */
function corsProxyPlugin(): Plugin {
  const registerMiddleware = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use((req: IncomingMessage, res: ServerResponse, next) => {
      const url = req.url || '';
      if (!url.startsWith('/api/')) return next();
      const target = parseProxyTarget(url);
      if (!target) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'invalid-proxy-target', message: 'Invalid proxy target' }));
        return;
      }
      void (async () => {
        let resolution: ProxyResolution;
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
        proxyReq.on('error', (e: Error) => {
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end(`proxy error: ${e.message}`);
        });
        req.pipe(proxyReq);
      })();
    });
  };

  return {
    name: 'cors-proxy',
    configureServer: registerMiddleware,
    configurePreviewServer: registerMiddleware,
  };
}

/**
 * 生成式技能真实 Shell 执行端点。
 * 规则：/api-v2/exec 转发到本地 sandbox-server（127.0.0.1:17891，端口从 .sandbox-port 锁文件读取）。
 * 若 sandbox 未启动，会在收到请求时自动拉起 sandbox-server 子进程，无需手动执行 node sandbox-server.mjs。
 */
function persistenceProxyPlugin(): Plugin {
  let persistenceChild: ChildProcess | null = null;
  let starting: Promise<number | null> | null = null;
  let childPort: number | null = null;
  const serviceToken = randomBytes(32).toString('base64url');
  const persistenceScript = join(projectRoot, 'persistence-server.mjs');
  const persistenceSkillsDir = join(projectRoot, 'server', 'skills');
  const DEFAULT_PORT = 17892;

  const portOpen = (port: number) => new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port, timeout: 400 });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(false));
  });

  const serviceReady = (port: number) => new Promise<boolean>((resolve) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/health',
      method: 'GET',
      headers: { 'X-Persistence-Service-Token': serviceToken },
      timeout: 400,
    }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.once('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.once('error', () => resolve(false));
    request.end();
  });

  /**
   * 终止持久化子进程：先 SIGTERM，1 秒后仍未退出就 SIGKILL。
   * 服务若卡在数据库收尾会忽略 SIGTERM，残留进程会一直占着端口，
   * 攒够 20 个后新的 Vite 实例就再也拉不起服务（界面报 Persistence server not running）。
   */
  const terminateChild = (child: ChildProcess) => {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    const force = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, 1000);
    force.unref();
    child.once('exit', () => clearTimeout(force));
  };

  const stopPersistence = () => {
    const child = persistenceChild;
    persistenceChild = null;
    childPort = null;
    if (child) terminateChild(child);
  };

  const ensurePersistence = async (): Promise<number | null> => {
    if (starting) return starting;
    starting = (async () => {
      // 已经由本 Vite 实例拉起的子进程无需在每个请求前探活：服务忙于压缩或读取长会话时，
      // 400 ms 健康检查会误判它已离线，导致刷新后会话请求收到伪 503。
      if (persistenceChild && childPort != null && persistenceChild.exitCode == null) return childPort;
      if (persistenceChild) stopPersistence();
      for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 20; port++) {
        if (await portOpen(port)) continue;
        childPort = port;
        const child = spawn(process.execPath, [persistenceScript, String(port)], {
          cwd: projectRoot,
          // stdout 交给服务自己保持安静；stderr 透传，启动失败时能在终端直接看到原因
          stdio: ['ignore', 'ignore', 'inherit'],
          windowsHide: true,
          env: {
            ...process.env,
            PERSISTENCE_SERVICE_TOKEN: serviceToken,
            // node:sqlite 在 Node 22 会打印 ExperimentalWarning；这是预期用法，不需要打扰用户
            NODE_NO_WARNINGS: '1',
            ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
          },
        });
        persistenceChild = child;
        child.on('exit', () => {
          if (persistenceChild === child) {
            persistenceChild = null;
            childPort = null;
          }
        });
        trackChildProcess(child);
        for (let attempt = 0; attempt < 30; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (await serviceReady(port)) return port;
        }
        terminateChild(child);
        if (persistenceChild === child) {
          persistenceChild = null;
          childPort = null;
        }
        return null;
      }
      return null;
    })().finally(() => {
      starting = null;
    });
    return starting;
  };

  const registerMiddleware = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use((req: IncomingMessage, res: ServerResponse, next) => {
        if (!req.url?.startsWith('/api-v3/')) return next();
        void (async () => {
          const port = await ensurePersistence();
          if (port == null) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, message: 'Persistence server not running' }));
            return;
          }
          const proxyReq = http.request({
            hostname: '127.0.0.1',
            port,
            path: req.url!.slice('/api-v3'.length),
            method: req.method,
            headers: { ...req.headers, 'x-persistence-service-token': serviceToken },
            // 不复用 keep-alive 连接：全局 agent 的保活连接可能已被服务端关闭，
            // 复用会偶发 ECONNRESET，被误判成服务掉线。
            agent: false,
          }, (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
            proxyRes.pipe(res);
          });
          proxyReq.once('error', (error: NodeJS.ErrnoException) => {
            // 只丢弃引用而不结束子进程会留下僵尸：它仍在监听，却再也没人跟踪，
            // 每次误判都会再拉起一个，最终把端口段占满。连接被拒才说明端口真的失效。
            if (childPort === port && error.code === 'ECONNREFUSED') stopPersistence();
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, message: `Persistence proxy error: ${error.message}` }));
          });
          req.pipe(proxyReq);
        })();
      });
  };

  return {
    name: 'persistence-proxy',
    closeBundle: stopPersistence,
    configureServer(server) {
      server.watcher.add([persistenceScript, persistenceSkillsDir]);
      server.watcher.on('change', (path) => {
        const changedPath = resolve(path);
        if (changedPath === persistenceScript || changedPath.startsWith(`${persistenceSkillsDir}/`)) stopPersistence();
      });
      // server.restart()（改配置等）会 close 旧 httpServer 并新建插件实例，
      // 不在这里收尾的话旧子进程会一直占着端口，重启 20 次后整段端口耗尽。
      server.httpServer?.once('close', stopPersistence);
      registerMiddleware(server);
    },
    configurePreviewServer(server) {
      server.httpServer?.once('close', stopPersistence);
      registerMiddleware(server);
    },
  };
}

const PREVIEW_PATH_PREFIX = '/api-v2/preview/';
const PREVIEW_MIME_TYPES: Record<string, string> = {
  '.avif': 'image/avif', '.bmp': 'image/bmp', '.css': 'text/css; charset=utf-8', '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8', '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.webp': 'image/webp', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.xml': 'application/xml; charset=utf-8',
};

function previewMimeType(path: string): string {
  return PREVIEW_MIME_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

function isPreviewPath(path: string): boolean {
  return Boolean(path) && !path.startsWith('/') && !path.split('/').some((segment) => segment === '.' || segment === '..' || !segment);
}

function workspacePreviewPlugin(): Plugin {
  const registerMiddleware = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use((req: IncomingMessage, res: ServerResponse, next) => {
      if (req.method !== 'GET' || !req.url?.startsWith(PREVIEW_PATH_PREFIX)) return next();
      const parsed = new URL(req.url, 'http://preview.local');
      const encodedPreviewPath = parsed.pathname.slice(PREVIEW_PATH_PREFIX.length);
      const [encodedSession, ...pathParts] = encodedPreviewPath.split('/');
      let session: string;
      let path: string;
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
      const sandbox = (server.config.plugins ?? []).find((plugin) => plugin.name === 'sandbox-proxy') as { previewFile?: (session: string, path: string) => Promise<Buffer | null> } | undefined;
      if (!sandbox?.previewFile) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Preview service unavailable');
        return;
      }
      void sandbox.previewFile(session, path).then((content) => {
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
    });
  };
  return { name: 'workspace-preview', configureServer: registerMiddleware, configurePreviewServer: registerMiddleware };
}

function sandboxProxyPlugin(): Plugin {
  let sandboxChild: ChildProcess | null = null;
  let starting: Promise<number | null> | null = null;
  let childPort: number | null = null;
  const serviceToken = randomBytes(32).toString('base64url');
  const approvalToken = randomBytes(32).toString('base64url');
  const lockPath = join(process.env.TAVERN_HARNESS_RUNTIME_DIR || projectRoot, '.sandbox-port');
  const SANDBOX_SCRIPT = join(projectRoot, 'sandbox-server.mjs');
  const DEFAULT_PORT = 17891;

  const loadPort = () => {
    try {
      if (existsSync(lockPath)) {
        const p = parseInt(readFileSync(lockPath, 'utf8').trim(), 10);
        if (!Number.isNaN(p) && p > 0) return p;
      }
    } catch {
      /* ignore */
    }
    return null;
  };

  /** 探测 127.0.0.1:port 是否已有服务监听 */
  const portOpen = (port: number) =>
    new Promise<boolean>((resolve) => {
      const sock = net.connect({ host: '127.0.0.1', port, timeout: 400 });
      sock.once('connect', () => {
        sock.destroy();
        resolve(true);
      });
      sock.once('timeout', () => {
        sock.destroy();
        resolve(false);
      });
      sock.once('error', () => resolve(false));
    });

  const serviceReady = (port: number) =>
    new Promise<boolean>((resolve) => {
      const body = JSON.stringify({ script: 'echo ready' });
      const request = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/exec',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-Command-Service-Token': serviceToken,
        },
        timeout: 400,
      }, (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      });
      request.once('timeout', () => {
        request.destroy();
        resolve(false);
      });
      request.once('error', () => resolve(false));
      request.end(body);
    });

  const findAvailablePort = async () => {
    for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 20; port++) {
      if (!(await portOpen(port))) return port;
    }
    return null;
  };

  const stopSandbox = () => {
    const child = sandboxChild;
    sandboxChild = null;
    childPort = null;
    try {
      child?.kill();
    } catch {
      /* ignore */
    }
  };

  /** 确保 sandbox-server 在运行：已有则复用；否则自动拉起并等待就绪 */
  const ensureSandbox = async (): Promise<number | null> => {
    if (starting) return starting;
    starting = (async () => {
      // 1) 复用已在运行的沙箱（手动启动/上次 vite 拉起）
      const known = loadPort() ?? DEFAULT_PORT;
      if ((await portOpen(known)) && (await serviceReady(known))) return known;
      if (known !== DEFAULT_PORT && (await portOpen(DEFAULT_PORT)) && (await serviceReady(DEFAULT_PORT))) return DEFAULT_PORT;
      // 2) 自动拉起子进程
      if (!sandboxChild && existsSync(SANDBOX_SCRIPT)) {
        const availablePort = await findAvailablePort();
        if (availablePort == null) return null;
        childPort = availablePort;
        const child = spawn(process.execPath, [SANDBOX_SCRIPT, String(availablePort)], {
          cwd: projectRoot,
          // stdout 保持安静；stderr 透传，方便定位沙箱服务启动失败
          stdio: ['ignore', 'ignore', 'inherit'],
          windowsHide: true,
          env: {
            ...process.env,
            COMMAND_SERVICE_TOKEN: serviceToken,
            COMMAND_APPROVAL_TOKEN: approvalToken,
            ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
          },
        });
        sandboxChild = child;
        child.on('exit', () => {
          if (sandboxChild !== child) return;
          sandboxChild = null;
          childPort = null;
        });
        child.unref();
        trackChildProcess(child);
      }
      if (!sandboxChild) return null;
      // 3) 等待就绪（最多 3s）
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 100));
        if (childPort != null && (await serviceReady(childPort))) return childPort;
      }
      return null;
    })().finally(() => {
      starting = null;
    });
    return starting;
  };

  const previewFile = async (session: string, path: string): Promise<Buffer | null> => {
    const port = await ensureSandbox();
    if (!port) return null;
    const body = JSON.stringify({ session, path });
    return new Promise((resolvePreview) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/preview_read',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-Command-Service-Token': serviceToken,
        },
        timeout: 5_000,
      }, (response) => {
        let raw = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { raw += chunk; });
        response.on('end', () => {
          try {
            const payload = JSON.parse(raw) as { ok?: boolean; content?: string };
            resolvePreview(response.statusCode === 200 && payload.ok && typeof payload.content === 'string'
              ? Buffer.from(payload.content, 'base64')
              : null);
          } catch {
            resolvePreview(null);
          }
        });
      });
      request.once('timeout', () => {
        request.destroy();
        resolvePreview(null);
      });
      request.once('error', () => resolvePreview(null));
      request.end(body);
    });
  };

  const registerMiddleware = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use((req: IncomingMessage, res: ServerResponse, next) => {
      // 转发与沙箱服务相关的端点：/exec 及真实工作区文件端点
      const m = /^\/api-v2\/(exec|approve|file_read|file_write|file_write_base64|file_delete|file_list|preview_read|workspace_open|session_create|session_delete|skill_mount|skill_unmount|skill_mount_all|skill_unmount_all)$/.exec(req.url || '');
      if (!m || req.method !== 'POST') return next();
      if (m[1] === 'workspace_open' && !isLoopbackRequest(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'workspace_open_local_only', message: 'opening the workspace in the system file manager is only available on this device' }));
        return;
      }
      void (async () => {
        const port = await ensureSandbox();
        if (!port) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, message: 'sandbox server not running' }));
          return;
        }
        const forwardedHeaders = {
          ...req.headers,
          'x-command-service-token': serviceToken,
          ...(m[1] === 'approve' ? { 'x-command-approval-token': approvalToken } : {}),
        };
        const proxyReq = http.request(
          { protocol: 'http:', hostname: '127.0.0.1', port, path: `/${m[1]}`, method: 'POST', headers: forwardedHeaders },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
            proxyRes.pipe(res);
          }
        );
        proxyReq.on('error', (e: Error) => {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, message: `sandbox proxy error: ${e.message}` }));
        });
        req.pipe(proxyReq);
      })();
    });
  };

  return {
    name: 'sandbox-proxy',
    previewFile,
    closeBundle() {
      stopSandbox();
    },
    configureServer(server) {
      server.watcher.add(SANDBOX_SCRIPT);
      server.watcher.on('change', (path) => {
        if (path === SANDBOX_SCRIPT) stopSandbox();
      });
      registerMiddleware(server);
    },
    configurePreviewServer: registerMiddleware,
  };
}

export default defineConfig({
  plugins: [apiBoundaryPlugin(), react(), lanAddressPlugin(), githubOAuthProxyPlugin(), corsProxyPlugin(), persistenceProxyPlugin(), sandboxProxyPlugin(), workspacePreviewPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  optimizeDeps: {
    force: true,
    include: [
      '@dnd-kit/core',
      '@dnd-kit/sortable',
      '@dnd-kit/utilities',
      'dexie',
      'dompurify',
      'katex',
      'marked',
      'react',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'react-dom',
      'react-dom/client',
      'use-sync-external-store/shim/with-selector',
      'zustand',
    ],
  },
  server: {
    port: 5173,
    open: false,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
});