const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');

let mainWindow = null;
let localServer = null;
let desktopCore = null;
let autoUpdaterInstance = null;
let updateCheckInFlight = false;
let updateReadyVersion = '';

const RELEASES_LATEST_URL = 'https://github.com/Tody0224/SouLinker/releases/latest';
const RELEASES_API_URL = 'https://api.github.com/repos/Tody0224/SouLinker/releases/latest';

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

function getCoopServerUrl() {
  const settings = loadSettings();
  const raw = typeof settings.coopServerUrl === 'string' ? settings.coopServerUrl : '';
  return desktopCore?.normalizeCoopServerUrl ? desktopCore.normalizeCoopServerUrl(raw) : raw.trim();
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

function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send(channel, payload);
  } catch {}
}

function emitUpdateStatus(payload) {
  sendToRenderer('desktop:update-status', payload);
}

function fetchLatestReleaseJson() {
  return new Promise((resolve, reject) => {
    const req = https.get(
      RELEASES_API_URL,
      { headers: { 'User-Agent': `SouLinker-Desktop/${app.getVersion()}`, Accept: 'application/vnd.github+json' } },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.setTimeout(8000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function initAutoUpdater() {
  if (!app.isPackaged || !desktopCore) return;
  if (!desktopCore.isSelfUpdatablePlatform(process.platform, process.env)) return;
  if (autoUpdaterInstance) return;

  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;

    autoUpdater.on('checking-for-update', () => {
      emitUpdateStatus({ status: 'checking' });
    });

    autoUpdater.on('update-available', (info) => {
      emitUpdateStatus({ status: 'available', version: info?.version || '' });
    });

    autoUpdater.on('update-not-available', () => {
      emitUpdateStatus({ status: 'up-to-date', version: app.getVersion() });
    });

    autoUpdater.on('download-progress', (progress) => {
      const percent = Math.max(0, Math.min(100, Math.round(progress?.percent || 0)));
      emitUpdateStatus({ status: 'downloading', percent });
    });

    autoUpdater.on('update-downloaded', (info) => {
      updateReadyVersion = info?.version || '';
      emitUpdateStatus({ status: 'downloaded', version: updateReadyVersion, canInstall: true });
      if (mainWindow && !mainWindow.isDestroyed()) {
        dialog
          .showMessageBox(mainWindow, {
            type: 'info',
            title: 'Atualização pronta',
            message: `A versão ${updateReadyVersion || 'nova'} do SouLinker foi baixada.`,
            detail: 'Reinicie agora para instalar a atualização.',
            buttons: ['Reiniciar e atualizar', 'Depois'],
            defaultId: 0,
            cancelId: 1,
          })
          .then(({ response }) => {
            if (response === 0) {
              autoUpdater.quitAndInstall(false, true);
            }
          })
          .catch(() => {});
      }
    });

    autoUpdater.on('error', (err) => {
      emitUpdateStatus({ status: 'error', message: err?.message || 'Erro ao verificar atualização.' });
    });

    autoUpdaterInstance = autoUpdater;
  } catch {
    autoUpdaterInstance = null;
  }
}

async function checkForUpdates({ manual = false } = {}) {
  if (updateCheckInFlight) return { ok: false, busy: true };
  if (!app.isPackaged) {
    if (manual && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'Atualizações',
        message: 'Verificação disponível apenas na versão instalada.',
      }).catch(() => {});
    }
    return { ok: false, dev: true };
  }

  updateCheckInFlight = true;
  try {
    if (desktopCore?.isSelfUpdatablePlatform(process.platform, process.env)) {
      initAutoUpdater();
      if (!autoUpdaterInstance) {
        return { ok: false, error: 'Updater indisponível' };
      }
      const result = await autoUpdaterInstance.checkForUpdates();
      const latestVersion = result?.updateInfo?.version || '';
      if (manual && latestVersion && desktopCore.compareSemver(latestVersion, app.getVersion()) <= 0) {
        if (mainWindow && !mainWindow.isDestroyed()) {
          dialog.showMessageBox(mainWindow, {
            type: 'info',
            title: 'SouLinker atualizado',
            message: `Você já está na versão mais recente (v${app.getVersion()}).`,
          }).catch(() => {});
        }
      }
      return { ok: true, mode: 'auto', version: latestVersion };
    }

    // Linux .deb fallback: check latest release metadata and offer direct download page.
    emitUpdateStatus({ status: 'checking' });
    const release = await fetchLatestReleaseJson();
    const latestTag = String(release?.tag_name || '').replace(/^v/i, '');
    const releaseUrl = /^https:\/\/github\.com\//i.test(String(release?.html_url || ''))
      ? release.html_url
      : RELEASES_LATEST_URL;

    if (latestTag && desktopCore?.compareSemver(latestTag, app.getVersion()) > 0) {
      emitUpdateStatus({ status: 'manual-available', version: latestTag, url: releaseUrl, canInstall: false });
      if (manual && mainWindow && !mainWindow.isDestroyed()) {
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: 'Nova versão disponível',
          message: `SouLinker v${latestTag} está disponível.`,
          detail: 'Baixe o pacote mais recente para atualizar.',
          buttons: ['Abrir download', 'Depois'],
          defaultId: 0,
          cancelId: 1,
        });
        if (response === 0) {
          shell.openExternal(releaseUrl);
        }
      }
      return { ok: true, mode: 'manual', available: true, version: latestTag, url: releaseUrl };
    }

    emitUpdateStatus({ status: 'up-to-date', version: app.getVersion() });
    if (manual && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'SouLinker atualizado',
        message: `Você já está na versão mais recente (v${app.getVersion()}).`,
      }).catch(() => {});
    }
    return { ok: true, mode: 'manual', available: false, version: app.getVersion() };
  } catch (err) {
    emitUpdateStatus({ status: 'error', message: err?.message || 'Sem conexão com atualizações.' });
    if (manual && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'Atualizações',
        message: 'Não foi possível verificar atualizações agora.',
      }).catch(() => {});
    }
    return { ok: false, error: err?.message || 'Update check failed' };
  } finally {
    updateCheckInFlight = false;
  }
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
      label: 'Co-op',
      submenu: [
        {
          label: 'Configurar servidor',
          click: () => sendToRenderer('desktop:open-server-config', {}),
        },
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
          label: 'Verificar atualizações',
          click: () => checkForUpdates({ manual: true }),
        },
        { type: 'separator' },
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
    coopServerUrl: getCoopServerUrl(),
    canAutoUpdate: Boolean(desktopCore?.isSelfUpdatablePlatform(process.platform, process.env)),
  }));

  ipcMain.handle('desktop:get-server-url', () => getCoopServerUrl());

  ipcMain.handle('desktop:set-server-url', (_event, { url } = {}) => {
    const raw = String(url || '').trim();
    if (!raw) {
      saveSettings({ coopServerUrl: '' });
      return { ok: true, url: '' };
    }
    const normalized = desktopCore?.normalizeCoopServerUrl
      ? desktopCore.normalizeCoopServerUrl(raw)
      : '';
    if (!normalized) {
      return { ok: false, error: 'Endereço inválido. Use https://seu-servidor.com ou http://IP:porta.' };
    }
    saveSettings({ coopServerUrl: normalized });
    return { ok: true, url: normalized };
  });

  ipcMain.handle('desktop:check-for-updates', () => checkForUpdates({ manual: true }));

  ipcMain.handle('desktop:install-update', () => {
    if (autoUpdaterInstance && updateReadyVersion) {
      autoUpdaterInstance.quitAndInstall(false, true);
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('desktop:open-external', (_event, { url } = {}) => {
    const target = String(url || '').trim();
    if (!/^https?:\/\//i.test(target)) return { ok: false };
    shell.openExternal(target);
    return { ok: true };
  });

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
    icon: path.join(wwwDir, 'assets', 'soulinker-icon.png'),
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

  if (app.isPackaged) {
    setTimeout(() => {
      checkForUpdates({ manual: false }).catch(() => {});
    }, 3500);
  }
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
