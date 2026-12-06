import { app, BrowserWindow, shell } from 'electron';
import { preview } from 'vite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestLocalNetworkPermission } from './local-network-permission.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let webServer;
let mainWindow;

async function startWebServer() {
  webServer = await preview({
    root,
    configFile: join(root, 'vite.config.ts'),
    preview: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
  });
  const address = webServer.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Unable to determine desktop server port');
  return `http://127.0.0.1:${address.port}/`;
}

async function createWindow() {
  process.env.TAVERN_HARNESS_DATA_DIR = app.getPath('userData');
  process.env.TAVERN_HARNESS_RUNTIME_DIR = app.getPath('userData');
  process.env.TAVERN_HARNESS_WORKSPACE ||= join(app.getPath('userData'), 'sandbox_workspace');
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

app.on('before-quit', () => {
  void webServer?.close();
});
