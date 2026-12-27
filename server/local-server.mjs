#!/usr/bin/env node
/**
 * Tavern Harness 独立本地服务入口。
 *
 * 提供：
 *   - dist/ 下的前端静态文件（构建产物）
 *   - 持久化服务代理 /api-v3、沙箱子进程与 /api-v2 代理、CORS 代理 /api/、
 *     GitHub Device Flow 代理、工作区文件预览、/api-v2/lan-address 等
 *   - API 请求边界检查
 *
 * 与 server/local-service/vite-plugin.mjs 共用同一套中间件实现。
 * 可通过 `node server/local-server.mjs --host 127.0.0.1 --port 5173` 直接启动，
 * 也可作为模块被 CLI / Electron 调用。
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { networkInterfaces } from 'node:os';
import { isApiPath, parseAllowedHosts } from './local-service/api-boundary.mjs';
import { createLocalService } from './local-service/local-service.mjs';
import { createStaticMiddleware } from './local-service/static-files.mjs';

const defaultProjectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function localHostFor(host) {
  if (host === '0.0.0.0' || host === '::' || host === '') return 'localhost';
  if (host === '::1') return '[::1]';
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

export function describeServerUrls(host, port) {
  const local = [`http://${localHostFor(host)}:${port}/`];
  const network = [];
  if (host === '0.0.0.0' || host === '::' || host === '') {
    for (const interfaces of Object.values(networkInterfaces())) {
      for (const entry of interfaces ?? []) {
        if (entry.family === 'IPv4' && !entry.internal) network.push(`http://${entry.address}:${port}/`);
      }
    }
  } else if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    network.push(`http://${host.includes(':') ? `[${host}]` : host}:${port}/`);
  }
  return { local, network };
}

function listenOnce(server, port, host) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error) => {
      server.off('listening', onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolveListen();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/**
 * 启动独立本地服务。
 *
 * @param {object} [options]
 * @param {string} [options.root] 仓库 / 应用根目录
 * @param {string} [options.host] 监听地址，默认 127.0.0.1
 * @param {number} [options.port] 端口；0 表示随机端口；被占用时默认向后顺延
 * @param {boolean} [options.strictPort] 端口被占用时直接报错，不顺延
 * @param {string} [options.serveDir] 前端静态文件目录，默认 <root>/dist
 * @param {string} [options.version] 应用版本号，默认读 <root>/package.json
 * @param {'child-process' | 'in-process'} [options.runtime] 服务运行方式，默认 child-process
 * @param {NodeJS.Platform} [options.platform] 运行平台（测试可模拟 android）
 * @param {typeof fetch} [options.fetchImpl] 更新检查的上游请求实现（测试可注入）
 */
export async function startLocalServer({
  root = defaultProjectRoot,
  host = '127.0.0.1',
  port = 5173,
  strictPort = false,
  serveDir = join(root, 'dist'),
  version,
  runtime = 'child-process',
  platform = process.platform,
  fetchImpl = globalThis.fetch,
} = {}) {
  const projectRoot = resolve(root);
  process.env.TAVERN_HARNESS_PROJECT_DIR ||= process.cwd();

  const appVersion = version ?? JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')).version;
  const service = createLocalService({
    projectRoot,
    version: appVersion,
    allowedHosts: parseAllowedHosts(process.env.TAVERN_ALLOWED_HOSTS),
    runtime,
    platform,
    fetchImpl,
  });
  const stack = [...service.middlewares, createStaticMiddleware(serveDir)];

  const requestHandler = (req, res) => {
    let index = 0;
    const fail = (error) => {
      if (res.headersSent) {
        res.destroy(error instanceof Error ? error : undefined);
        return;
      }
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) }));
    };
    const next = (error) => {
      if (res.writableEnded || res.destroyed) return;
      if (error) return fail(error);
      const middleware = stack[index++];
      if (!middleware) {
        const pathname = (req.url ?? '').split('?')[0];
        if (isApiPath(pathname)) {
          res.writeHead(404, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify({ ok: false, message: 'Not Found' }));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      try {
        middleware(req, res, next);
      } catch (error) {
        fail(error);
      }
    };
    next();
  };

  const server = http.createServer(requestHandler);
  let actualPort = port;
  const maxAttempts = port === 0 ? 1 : 100;
  let lastError = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidatePort = port === 0 ? 0 : port + attempt;
    try {
      await listenOnce(server, candidatePort, host);
      const address = server.address();
      actualPort = address && typeof address !== 'string' ? address.port : candidatePort;
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      if (error.code !== 'EADDRINUSE' || strictPort) throw error;
    }
  }
  if (lastError) throw lastError;

  const { local, network } = describeServerUrls(host, actualPort);
  let closePromise = null;
  /**
   * 先停止接受请求并断开连接，再等待服务实例拉起的子进程全部退出。
   * 可重复调用：同一个 Promise 在清理完成后 resolve。
   */
  const close = () => {
    if (closePromise) return closePromise;
    const serverClosed = new Promise((resolveClosed) => server.close(() => resolveClosed()));
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    const serviceClosed = service.close();
    closePromise = Promise.allSettled([serverClosed, serviceClosed]).then(() => {});
    return closePromise;
  };
  server.once('close', () => {
    void service.close();
  });

  return {
    server,
    host,
    port: actualPort,
    url: local[0],
    localUrls: local,
    networkUrls: network,
    service,
    close,
  };
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--host') options.host = argv[++i];
    else if (arg.startsWith('--host=')) options.host = arg.slice('--host='.length);
    else if (arg === '--port') options.port = Number(argv[++i]);
    else if (arg.startsWith('--port=')) options.port = Number(arg.slice('--port='.length));
    else if (arg === '--strictPort' || arg === '--strict-port') options.strictPort = true;
    else if (arg === '--dist') options.serveDir = argv[++i];
    else if (arg.startsWith('--dist=')) options.serveDir = arg.slice('--dist='.length);
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const cliOptions = parseArgs(process.argv.slice(2));
  if (cliOptions.help) {
    console.log('用法: node server/local-server.mjs [--host 127.0.0.1] [--port 5173] [--strictPort] [--dist dist]');
  } else {
    try {
      const started = await startLocalServer(cliOptions);
      for (const url of started.localUrls) console.log(`  ➜  Local:   ${url}`);
      for (const url of started.networkUrls) console.log(`  ➜  Network: ${url}`);
      console.log('\nTavern Harness 已启动。按 Ctrl+C 停止。');
      let shuttingDown = false;
      const shutdown = () => {
        if (shuttingDown) return;
        shuttingDown = true;
        void started.close().finally(() => process.exit(0));
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    } catch (error) {
      console.error('启动失败:', error instanceof Error ? error.message : error);
      process.exit(1);
    }
  }
}
