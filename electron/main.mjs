import { app, BrowserWindow, shell } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestLocalNetworkPermission } from './local-network-permission.mjs';
import { registerDesktopUpdater } from './updater.mjs';
import { startLocalServer } from '../server/local-server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let webServer;
let serverPromise;
let mainWindow;
let shuttingDown = false;
let cleanupDone = false;
let shutdownPromise;

function configureDirectories() {
  process.env.TAVERN_HARNESS_DATA_DIR = app.getPath('userData');
  process.env.TAVERN_HARNESS_RUNTIME_DIR = app.getPath('userData');
  process.env.TAVERN_HARNESS_WORKSPACE ||= join(app.getPath('userData'), 'sandbox_workspace');
}

/**
 * 桌面服务器属于整个应用：只启动一次，窗口重建 / 重新激活都复用同一个
 * origin 与同一组子服务，不会在后台多出一套持久化和沙箱进程。
 */
async function ensureWebServer() {
  if (webServer) return `http://127.0.0.1:${webServer.port}/`;
  if (!serverPromise) {
    serverPromise = startLocalServer({ root, host: '0.0.0.0', port: 0 })
      .then((server) => {
        webServer = server;
        return `http://127.0.0.1:${server.port}/`;
      })
      .catch((error) => {
        serverPromise = undefined;
        throw error;
      });
  }
  return serverPromise;
}

async function startWebServer() {
  // 与 CLI / Vite dev 共用同一套本地服务中间件；直接服务 dist 构建产物。
  return ensureWebServer();
}

async function createWindow() {
  configureDirectories();
  const url = await startWebServer();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Tavern Harness',
    icon: join(root, 'public', 'tavern-harness-logo.png'),
    show: false,
    opacity: 0,
    backgroundColor: '#17120f',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(root, 'electron', 'preload.cjs'),
    },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  hideWindowBeforeClose(mainWindow);
  await mainWindow.loadURL(url);
  await Promise.race([
    mainWindow.webContents.executeJavaScript(`new Promise((resolve) => {
      const ready = () => document.querySelector('.app-shell, .init-error');
      if (ready()) return resolve();
      const observer = new MutationObserver(() => {
        if (!ready()) return;
        observer.disconnect();
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });
      observer.observe(document.body, { childList: true, subtree: true });
    })`),
    new Promise((resolve) => setTimeout(resolve, 15_000)),
  ]);
  mainWindow.showInactive();
  await new Promise((resolve) => setTimeout(resolve, 80));
  mainWindow.setOpacity(1);
  mainWindow.focus();
}

function hideWindowBeforeClose(window) {
  window.on('close', () => {
    window.setOpacity(0);
    window.hide();
  });
}

app.whenReady().then(() => {
  configureDirectories();
  registerDesktopUpdater();
  requestLocalNetworkPermission();
  return createWindow();
}).catch((error) => {
  console.error('[desktop] startup failed', error);
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/**
 * 关闭服务器会等待持久化 / 沙箱子进程真正退出；主进程必须等它完成再退出。
 * 最多等 8 秒，避免单个子进程卡死导致应用永远关不掉。
 */
function closeWebServer() {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    if (serverPromise) {
      try {
        await serverPromise;
      } catch {
        /* 启动失败时没有可关闭的服务器 */
      }
    }
    if (!webServer) return;
    await Promise.race([
      webServer.close(),
      new Promise((resolve) => setTimeout(resolve, 8_000)),
    ]);
  })();
  return shutdownPromise;
}

app.on('before-quit', (event) => {
  if (cleanupDone) return;
  event.preventDefault();
  if (shuttingDown) return;
  shuttingDown = true;
  void closeWebServer().finally(() => {
    cleanupDone = true;
    app.quit();
  });
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => app.quit());
}
