/**
 * 本地服务的组合入口（不依赖 Vite）。
 *
 * 返回的每个 middleware 都是 (req, res, next) 形式，按 middlewares 的顺序
 * 挂到任意 connect 风格中间件链（Vite 的 server.middlewares）或独立 HTTP
 * 服务器（server/local-server.mjs）上。Vite 插件只是这里的薄适配层。
 */
import { createApiBoundary } from './api-boundary.mjs';
import {
  createCorsProxyMiddleware,
  createGithubOAuthProxyMiddleware,
  createLanAddressMiddleware,
  createWorkspacePreviewMiddleware,
} from './http-middlewares.mjs';
import { createPersistenceProxy } from './persistence-proxy.mjs';
import { createSandboxProxy } from './sandbox-proxy.mjs';
import { createUpdateMiddleware } from './update-middleware.mjs';

/**
 * @param {object} options
 * @param {string} options.projectRoot 仓库 / 应用根目录（persistence-server.mjs 所在处）
 * @param {string} options.version 应用版本号（GitHub 代理的 User-Agent 使用）
 * @param {readonly string[]} [options.allowedHosts] TAVERN_ALLOWED_HOSTS 解析结果
 * @param {NodeJS.ProcessEnv} [options.env] 服务子进程的环境变量来源
 * @param {'child-process' | 'in-process'} [options.runtime] 服务运行方式，默认 child-process
 * @param {NodeJS.Platform} [options.platform] 运行平台（测试可模拟 android）
 * @param {typeof fetch} [options.fetchImpl] 更新检查的上游请求实现（测试可注入）
 */
export function createLocalService({
  projectRoot,
  version,
  allowedHosts = [],
  env = process.env,
  runtime = 'child-process',
  platform = process.platform,
  fetchImpl = globalThis.fetch,
}) {
  const persistence = createPersistenceProxy({ projectRoot, env, runtime, platform });
  const sandbox = createSandboxProxy({ projectRoot, env, runtime, platform });
  let closePromise = null;
  const middlewares = [
    createApiBoundary({ allowedHosts }),
    createLanAddressMiddleware(),
    createGithubOAuthProxyMiddleware(version),
    createUpdateMiddleware({ version, platform, fetchImpl }),
    createCorsProxyMiddleware(),
    persistence.middleware,
    sandbox.middleware,
    createWorkspacePreviewMiddleware(sandbox.previewFile),
  ];

  return {
    middlewares,
    previewFile: sandbox.previewFile,
    persistence,
    sandbox,
    /** 停止并等待本服务拉起的所有子进程退出；可重复调用。 */
    close() {
      closePromise ??= Promise.allSettled([persistence.close(), sandbox.close()]).then(() => {});
      return closePromise;
    },
  };
}
