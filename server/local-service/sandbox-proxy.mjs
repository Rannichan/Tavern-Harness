/**
 * 本地沙箱服务的子进程监管与 /api-v2 端点代理。
 *
 * 规则：/api-v2/exec、文件读写、approve 等端点转发到本地 sandbox-server
 * （默认 127.0.0.1:17891，端口由 .sandbox-port 锁文件记录）。
 * 若沙箱未启动，会在收到请求时自动拉起 sandbox-server 子进程。
 *
 * 该模块不依赖 Vite：Vite 开发/预览服务器与独立的本地服务入口共用同一份实现。
 */
import http from 'node:http';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stopChildProcess, trackChildProcess } from './child-processes.mjs';

const SANDBOX_ENDPOINTS = /^\/api-v2\/(exec|approve|file_read|file_write|file_write_base64|file_delete|file_list|preview_read|workspace_open|session_create|session_delete|skill_mount|skill_unmount|skill_mount_all|skill_unmount_all)$/;

function isLoopbackRequest(req) {
  const address = req.socket.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export function createSandboxProxy({
  projectRoot,
  env = process.env,
  runtime = 'child-process',
  platform = process.platform,
}) {
  let sandboxChild = null;
  let inProcessService = null;
  let inProcessPort = null;
  let starting = null;
  let childPort = null;
  let closed = false;
  let closePromise = null;
  const pendingStops = new Set();
  const serviceToken = randomBytes(32).toString('base64url');
  const approvalToken = randomBytes(32).toString('base64url');
  const lockPath = join(env.TAVERN_HARNESS_RUNTIME_DIR || projectRoot, '.sandbox-port');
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
  const portOpen = (port) =>
    new Promise((resolve) => {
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

  const serviceReady = (port) =>
    new Promise((resolve) => {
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

  const stop = () => {
    if (runtime === 'in-process') {
      const service = inProcessService;
      inProcessService = null;
      inProcessPort = null;
      return service ? Promise.resolve(service.close()).catch(() => {}) : Promise.resolve();
    }
    const child = sandboxChild;
    sandboxChild = null;
    childPort = null;
    if (!child) return Promise.resolve();
    const stopping = stopChildProcess(child);
    pendingStops.add(stopping);
    void stopping.then(() => pendingStops.delete(stopping));
    return stopping;
  };

  /** 确保 sandbox-server 在运行：已有则复用；否则自动拉起并等待就绪 */
  const ensureSandbox = async () => {
    if (closed) return null;
    if (runtime === 'in-process' && inProcessPort != null) return inProcessPort;
    if (starting) return starting;
    starting = (async () => {
      if (closed) return null;
      if (runtime === 'in-process') {
        let service;
        try {
          const { startSandboxServer } = await import(
            pathToFileURL(join(projectRoot, 'sandbox-server.mjs')).href
          );
          service = await startSandboxServer({
            port: 0,
            env: { ...env, COMMAND_SERVICE_TOKEN: serviceToken, COMMAND_APPROVAL_TOKEN: approvalToken },
            serviceToken,
            approvalToken,
            lockFile: null,
            platform,
          });
        } catch (error) {
          console.error('[sandbox-proxy] failed to start in-process sandbox service:', error instanceof Error ? error.message : error);
          return null;
        }
        if (closed) {
          await service.close().catch(() => {});
          return null;
        }
        inProcessService = service;
        inProcessPort = service.port;
        return service.port;
      }
      // 1) 复用已在运行的沙箱（手动启动/上次由本服务拉起）
      const known = loadPort() ?? DEFAULT_PORT;
      if ((await portOpen(known)) && (await serviceReady(known))) return known;
      if (known !== DEFAULT_PORT && (await portOpen(DEFAULT_PORT)) && (await serviceReady(DEFAULT_PORT))) return DEFAULT_PORT;
      // 2) 自动拉起子进程
      if (closed) return null;
      if (!sandboxChild && existsSync(SANDBOX_SCRIPT)) {
        const availablePort = await findAvailablePort();
        if (closed) return null;
        if (availablePort == null) return null;
        childPort = availablePort;
        const child = spawn(process.execPath, [SANDBOX_SCRIPT, String(availablePort)], {
          cwd: projectRoot,
          // stdout 保持安静；stderr 透传，方便定位沙箱服务启动失败
          stdio: ['ignore', 'ignore', 'inherit'],
          windowsHide: true,
          env: {
            ...env,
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
        if (closed) {
          const child = sandboxChild;
          if (child) {
            sandboxChild = null;
            childPort = null;
            await stopChildProcess(child);
          }
          return null;
        }
        if (childPort != null && (await serviceReady(childPort))) return childPort;
      }
      return null;
    })().finally(() => {
      starting = null;
    });
    return starting;
  };

  /** 永久关闭：拒绝新的子进程拉起，并等待已经启动/正在启动的子进程退出。 */
  const close = () => {
    if (closePromise) return closePromise;
    closed = true;
    closePromise = (async () => {
      await stop();
      if (starting) await starting.catch(() => {});
      await stop();
      await Promise.all([...pendingStops]);
    })();
    return closePromise;
  };

  const previewFile = async (session, path) => {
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
            const payload = JSON.parse(raw);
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

  const middleware = (req, res, next) => {
    // 转发与沙箱服务相关的端点：/exec 及真实工作区文件端点
    const m = SANDBOX_ENDPOINTS.exec(req.url || '');
    if (!m || req.method !== 'POST') return next();
    if (m[1] === 'workspace_open' && !isLoopbackRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'workspace_open_local_only', message: 'opening the workspace in the system file manager is only available on this device' }));
      return;
    }
    void (async () => {
      const port = await ensureSandbox();
      if (res.destroyed || res.writableEnded) return;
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
      proxyReq.on('error', (error) => {
        if (res.destroyed || res.writableEnded) return;
        if (res.headersSent) {
          res.destroy(error);
          return;
        }
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, message: `sandbox proxy error: ${error.message}` }));
      });
      req.pipe(proxyReq);
    })();
  };

  return {
    middleware,
    previewFile,
    ensureSandbox,
    stop,
    close,
    /** 供 Vite 开发服务器在源码变化时调用：下次请求会重新拉起最新代码。 */
    watchedPaths: [SANDBOX_SCRIPT],
  };
}
