/**
 * 本地持久化服务的子进程监管与同源代理。
 *
 * 规则：/api-v3/... 转发到本地 persistence-server（默认 127.0.0.1:17892，端口从
 * 17892 起向后探测）。若服务未启动，会在收到请求时自动拉起子进程，无需手动执行
 * node persistence-server.mjs。
 *
 * 该模块不依赖 Vite：Vite 开发/预览服务器与独立的本地服务入口共用同一份实现。
 */
import http from 'node:http';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stopChildProcess, trackChildProcess } from './child-processes.mjs';

export function createPersistenceProxy({
  projectRoot,
  env = process.env,
  runtime = 'child-process',
  platform = process.platform,
}) {
  let persistenceChild = null;
  let inProcessService = null;
  let inProcessPort = null;
  let starting = null;
  let childPort = null;
  let closed = false;
  let closePromise = null;
  const pendingStops = new Set();
  const serviceToken = randomBytes(32).toString('base64url');
  const persistenceScript = join(projectRoot, 'persistence-server.mjs');
  const persistenceSkillsDir = join(projectRoot, 'server', 'skills');
  const DEFAULT_PORT = 17892;

  const portOpen = (port) => new Promise((resolve) => {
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

  const serviceReady = (port) => new Promise((resolve) => {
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

  /** 停止当前实例：child-process 等子进程退出，in-process 关闭同进程服务。 */
  const stop = () => {
    if (runtime === 'in-process') {
      const service = inProcessService;
      inProcessService = null;
      inProcessPort = null;
      return service ? Promise.resolve(service.close()).catch(() => {}) : Promise.resolve();
    }
    const child = persistenceChild;
    persistenceChild = null;
    childPort = null;
    if (!child) return Promise.resolve();
    const stopping = stopChildProcess(child);
    pendingStops.add(stopping);
    void stopping.then(() => pendingStops.delete(stopping));
    return stopping;
  };

  const ensurePersistence = async () => {
    if (closed) return null;
    if (runtime === 'in-process' && inProcessPort != null) return inProcessPort;
    if (starting) return starting;
    starting = (async () => {
      if (closed) return null;
      if (runtime === 'in-process') {
        let service;
        try {
          // 动态导入：child-process 模式（以及 Vite dev）不加载 node:sqlite。
          // 运行时用 projectRoot 拼绝对 file URL：Vite 配置打包器无法静态解析，
          // 也不会受配置临时文件所在目录影响。
          const { startPersistenceServer } = await import(
            pathToFileURL(join(projectRoot, 'persistence-server.mjs')).href
          );
          service = await startPersistenceServer({
            port: 0,
            env: { ...env, PERSISTENCE_SERVICE_TOKEN: serviceToken, NODE_NO_WARNINGS: '1' },
            serviceToken,
            platform,
          });
        } catch (error) {
          console.error('[persistence-proxy] failed to start in-process persistence service:', error instanceof Error ? error.message : error);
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
      // 已经由本服务实例拉起的子进程无需在每个请求前探活：服务忙于压缩或读取长会话时，
      // 400 ms 健康检查会误判它已离线，导致刷新后会话请求收到伪 503。
      if (persistenceChild && childPort != null && persistenceChild.exitCode == null) return childPort;
      if (persistenceChild) stop();
      for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 20; port++) {
        if (closed) return null;
        if (await portOpen(port)) continue;
        if (closed) return null;
        childPort = port;
        const child = spawn(process.execPath, [persistenceScript, String(port)], {
          cwd: projectRoot,
          // stdout 交给服务自己保持安静；stderr 透传，启动失败时能在终端直接看到原因
          stdio: ['ignore', 'ignore', 'inherit'],
          windowsHide: true,
          env: {
            ...env,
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
          if (closed) {
            if (persistenceChild === child) {
              persistenceChild = null;
              childPort = null;
            }
            await stopChildProcess(child);
            return null;
          }
          if (await serviceReady(port)) return port;
        }
        await stopChildProcess(child);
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

  /**
   * 永久关闭：拒绝新的子进程拉起，并等待已经启动/正在启动的子进程退出。
   * 可重复调用；close() 完成后不会再有本实例启动的持久化服务残留。
   */
  const close = () => {
    if (closePromise) return closePromise;
    closed = true;
    closePromise = (async () => {
      await stop();
      if (starting) await starting.catch(() => {});
      // 启动竞态中可能刚好又登记了子进程；收尾时再停一次。
      await stop();
      await Promise.all([...pendingStops]);
    })();
    return closePromise;
  };

  const middleware = (req, res, next) => {
    if (!req.url?.startsWith('/api-v3/')) return next();
    void (async () => {
      const port = await ensurePersistence();
      if (res.destroyed || res.writableEnded) return;
      if (port == null) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, message: 'Persistence server not running' }));
        return;
      }
      const proxyReq = http.request({
        hostname: '127.0.0.1',
        port,
        path: req.url.slice('/api-v3'.length),
        method: req.method,
        headers: { ...req.headers, 'x-persistence-service-token': serviceToken },
        // 不复用 keep-alive 连接：全局 agent 的保活连接可能已被服务端关闭，
        // 复用会偶发 ECONNRESET，被误判成服务掉线。
        agent: false,
      }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      });
      proxyReq.once('error', (error) => {
        // 只丢弃引用而不结束子进程会留下僵尸：它仍在监听，却再也没人跟踪，
        // 每次误判都会再拉起一个，最终把端口段占满。连接被拒才说明端口真的失效。
        if ((childPort === port || inProcessPort === port) && error.code === 'ECONNREFUSED') stop();
        if (res.destroyed || res.writableEnded) return;
        if (res.headersSent) {
          res.destroy(error);
          return;
        }
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, message: `Persistence proxy error: ${error.message}` }));
      });
      req.pipe(proxyReq);
    })();
  };

  return {
    middleware,
    ensurePersistence,
    stop,
    close,
    /** 供 Vite 开发服务器在源码变化时监听：下次请求会重新拉起最新代码。 */
    watchedPaths: [persistenceScript, persistenceSkillsDir],
  };
}
