/**
 * Vite 开发 / 预览服务器的薄适配层。
 *
 * 逻辑全部在 local-service.mjs 中；这里只负责把中间件挂到 Vite 的 connect
 * 实例，并在开发模式下接通 watcher（源码变化时停掉对应子进程，下次请求重启），
 * 以及 httpServer 关闭（含 server.restart()）时释放子进程。
 */
import { resolve, sep } from 'node:path';
import { parseAllowedHosts } from './api-boundary.mjs';
import { createLocalService } from './local-service.mjs';

function isPathWithin(changedPath, watchedPath) {
  return changedPath === watchedPath || changedPath.startsWith(`${watchedPath}${sep}`);
}

export function createLocalServiceVitePlugin({ projectRoot, version }) {
  const createService = () => createLocalService({
    projectRoot,
    version,
    allowedHosts: parseAllowedHosts(process.env.TAVERN_ALLOWED_HOSTS),
  });

  const register = (server, service) => {
    for (const middleware of service.middlewares) server.middlewares.use(middleware);
  };

  return {
    name: 'tavern-local-service',
    configureServer(server) {
      const service = createService();
      const watched = [...service.persistence.watchedPaths, ...service.sandbox.watchedPaths];
      server.watcher.add(watched);
      server.watcher.on('change', (path) => {
        const changedPath = resolve(path);
        if (service.persistence.watchedPaths.some((watchedPath) => isPathWithin(changedPath, watchedPath))) {
          service.persistence.stop();
        }
        if (service.sandbox.watchedPaths.some((watchedPath) => isPathWithin(changedPath, watchedPath))) {
          service.sandbox.stop();
        }
      });
      // server.restart()（改配置等）会 close 旧 httpServer 并新建插件实例，
      // 不在这里收尾的话旧子进程会一直占着端口，重启 20 次后整段端口耗尽。
      server.httpServer?.once('close', () => service.close());
      register(server, service);
    },
    configurePreviewServer(server) {
      const service = createService();
      server.httpServer?.once('close', () => service.close());
      register(server, service);
    },
  };
}
