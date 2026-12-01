import { app, BrowserWindow, shell } from 'electron';
import { preview } from 'vite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
  await mainWindow.loadURL(url);
}

app.whenReady().then(createWindow).catch((error) => {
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
