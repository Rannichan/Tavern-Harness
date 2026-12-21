/**
 * 本地服务子进程统一登记：持久化服务、沙箱服务共用同一个进程退出监听。
 * 以前每次 spawn 都 process.once('exit', ...)，子进程反复拉起时监听器只增不减，
 * 累计 11 个就会触发 MaxListenersExceededWarning（持久化服务启动失败时尤其明显）。
 *
 * 登记表挂在 globalThis 上，避免同一进程里多次创建本地服务（例如 Vite 重启
 * 或测试里先后启动多个实例）时各自安装退出监听。
 */
const REGISTRY_KEY = '__tavernChildRegistry';

function getRegistry() {
  const holder = globalThis;
  return (holder[REGISTRY_KEY] ??= {
    children: new Set(),
    exitHookInstalled: false,
  });
}

export function trackChildProcess(child) {
  const registry = getRegistry();
  registry.children.add(child);
  child.once('exit', () => registry.children.delete(child));
  if (registry.exitHookInstalled) return;
  registry.exitHookInstalled = true;
  process.once('exit', () => {
    for (const tracked of registry.children) {
      try {
        tracked.kill();
      } catch {
        /* ignore */
      }
    }
  });
}

/**
 * 先礼后兵地终止子进程，并在它真正退出后才 resolve。
 *
 * 以前 stop() 只发 SIGTERM 就立即返回；CLI / Electron 随即退出进程，清理
 * 其实没有完成，卡在数据库收尾的子进程可能继续占着端口。这里等待 exit 事件，
 * 超时后升级为 SIGKILL；即使子进程不响应也有上限，不会拖死整个应用退出。
 */
export function stopChildProcess(child, { graceMs = 1000, forceWaitMs = 2000 } = {}) {
  if (!child || child.exitCode != null || child.signalCode != null) return Promise.resolve();
  return new Promise((resolveStop) => {
    let settled = false;
    let forceTimer;
    let hardTimer;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceTimer);
      clearTimeout(hardTimer);
      resolveStop();
    };
    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      finish();
      return;
    }
    forceTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已退出 */
      }
    }, graceMs);
    hardTimer = setTimeout(finish, graceMs + forceWaitMs);
  });
}
