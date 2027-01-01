const { app, BrowserWindow, ipcMain, Menu, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

let mainWindow = null;
let localServer = null;
let desktopCore = null;

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'desktop-settings.json');
}

function loadSettings() {
  try {
    const raw = fs.readFileSync(getSettingsPath(), 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function saveSettings(patch) {
  try {
    const current = loadSettings();
    const next = { ...current, ...patch };
    fs.mkdirSync(path.dirname(getSettingsPath()), { recursive: true });
    fs.writeFileSync(getSettingsPath(), JSON.stringify(next, null, 2), 'utf8');
  } catch {}
}

function getSavesDir() {
  const settings = loadSettings();
  if (settings.savesDir && typeof settings.savesDir === 'string') {
    fs.mkdirSync(settings.savesDir, { recursive: true });
    return settings.savesDir;
  }
  let baseDir = app.getPath('userData');
  try {
    baseDir = path.join(app.getPath('documents'), 'SouLinker');
  } catch {}
  const savesDir = path.join(baseDir, 'Saves');
  fs.mkdirSync(savesDir, { recursive: true });
  return savesDir;
}

function buildAppMenu(win) {
  const template = [
    {
      label: 'Arquivo',
      submenu: [
        {
          label: 'Abrir pasta de saves',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => shell.openPath(getSavesDir()),
        },
        { type: 'separator' },
        { label: 'Sair', role: 'quit' },
      ],
    },
    {
      label: 'Visualizar',
      submenu: [
        {
          label: 'Tela cheia',
          accelerator: 'F11',
          click: () => {
            if (!win || win.isDestroyed()) return;
            win.setFullScreen(!win.isFullScreen());
          },
        },
        { label: 'Recarregar', role: 'reload' },
        { type: 'separator' },
        { label: 'Redefinir Zoom', role: 'resetZoom' },
      ],
    },
    {
      label: 'Ajuda',
      submenu: [
        {
          label: 'Política de Privacidade',
          click: () => {
            if (localServer?.port) {
              shell.openExternal(`http://127.0.0.1:${localServer.port}/privacy.html`);
            }
          },
        },
        {
          label: 'Licenças & Aviso Legal',
          click: () => {
            if (localServer?.port) {
              shell.openExternal(`http://127.0.0.1:${localServer.port}/legal.html`);
            }
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:get-info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    savesDir: getSavesDir(),
  }));

  ipcMain.handle('desktop:open-saves-folder', async () => {
    const dir = getSavesDir();
    const err = await shell.openPath(dir);
    return { ok: !err, dir, error: err || null };
  });

  ipcMain.handle('desktop:write-save', (_event, { fileName, bytes }) => {
    if (!desktopCore) return { ok: false, error: 'Core not initialized' };
    try {
      const res = desktopCore.writeSaveAtomic(getSavesDir(), fileName, bytes);
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, error: err?.message || 'Write failed' };
    }
  });

  ipcMain.handle('desktop:read-save', (_event, { fileName }) => {
    if (!desktopCore) return { ok: false, bytes: null };
    try {
      const res = desktopCore.readSaveFile(getSavesDir(), fileName);
      if (!res) return { ok: false, bytes: null };
      return { ok: true, fileName: res.fileName, bytes: Array.from(res.bytes) };
    } catch (err) {
      return { ok: false, bytes: null, error: err?.message || 'Read failed' };
    }
  });

  ipcMain.handle('desktop:list-saves', () => {
    if (!desktopCore) return [];
    try {
      return desktopCore.listSaveFiles(getSavesDir());
    } catch {
      return [];
    }
  });

  ipcMain.handle('desktop:toggle-fullscreen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return next;
  });
}

async function createMainWindow() {
  desktopCore = await import('./lib/desktop-core.mjs');
  const wwwDir = path.join(__dirname, 'www');
  localServer = await desktopCore.createLocalStaticServer(wwwDir);

  const saved = loadSettings();
  const width = Number(saved.windowWidth) >= 960 ? Number(saved.windowWidth) : 1360;
  const height = Number(saved.windowHeight) >= 640 ? Number(saved.windowHeight) : 840;

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#080a0e',
    title: 'SouLinker Desktop',
    icon: path.join(wwwDir, 'pwa-512x512.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (saved.maximized) {
    mainWindow.maximize();
  }

  buildAppMenu(mainWindow);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('close', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const isMax = mainWindow.isMaximized();
    const bounds = mainWindow.getNormalBounds();
    saveSettings({
      maximized: isMax,
      windowWidth: bounds.width,
      windowHeight: bounds.height,
    });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(localServer.url);
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  await createMainWindow();

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createMainWindow();
    }
  });
});

app.on('window-all-closed', async () => {
  if (localServer) {
    try { await localServer.close(); } catch {}
    localServer = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
