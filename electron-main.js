const { app, BrowserWindow, Tray, Menu, nativeImage, shell, session, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { startServer, stopServer, registerLoginHandlers, notifyAuthChanged, dispatchMediaControl, PORT } = require('./server');
const sc = require('./lib/soundcloud');

// Allow instant audio playback from Phone Remote without requiring a manual click on PC
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let loginWindow = null;
let tray = null;
let isQuitting = false;

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function createAppIcon() {
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  if (fs.existsSync(iconPath)) {
    return nativeImage.createFromPath(iconPath);
  }
  return nativeImage.createEmpty();
}

function openSoundCloudLogin() {
  return new Promise((resolve) => {
    if (loginWindow && !loginWindow.isDestroyed()) {
      loginWindow.focus();
      return resolve({ ok: true, opened: true });
    }

    const scSession = session.fromPartition('persist:soundcloud-auth');
    let settled = false;

    const checkCookies = async () => {
      if (settled) return;
      try {
        const cookies = await scSession.cookies.get({ name: 'oauth_token' });
        const match = cookies.find(c => c.value && c.value.length > 10 && c.domain.includes('soundcloud.com'));
        if (match) {
          settled = true;
          sc.saveAuth(match.value);
          await notifyAuthChanged();
          if (loginWindow && !loginWindow.isDestroyed()) {
            loginWindow.close();
          }
          resolve({ ok: true, loggedIn: true });
        }
      } catch {}
    };

    const onCookieChanged = (_ev, cookie, _cause, removed) => {
      if (!removed && cookie.name === 'oauth_token' && cookie.domain.includes('soundcloud.com') && cookie.value) {
        checkCookies();
      }
    };
    scSession.cookies.on('changed', onCookieChanged);

    loginWindow = new BrowserWindow({
      width: 520,
      height: 700,
      parent: mainWindow || undefined,
      title: 'Вход в SoundCloud — SoundBridge',
      backgroundColor: '#111111',
      icon: createAppIcon(),
      autoHideMenuBar: true,
      webPreferences: {
        partition: 'persist:soundcloud-auth',
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    loginWindow.webContents.setUserAgent(CHROME_UA);
    loginWindow.loadURL('https://soundcloud.com/signin');

    loginWindow.webContents.on('did-navigate', () => checkCookies());
    loginWindow.webContents.on('did-finish-load', () => checkCookies());

    const poll = setInterval(() => {
      if (settled || !loginWindow || loginWindow.isDestroyed()) {
        clearInterval(poll);
        return;
      }
      checkCookies();
    }, 1200);

    loginWindow.on('closed', () => {
      clearInterval(poll);
      scSession.cookies.removeListener('changed', onCookieChanged);
      loginWindow = null;
      if (!settled) {
        settled = true;
        resolve({ ok: false, canceled: true });
      }
    });
  });
}

async function clearSoundCloudSession() {
  try {
    const scSession = session.fromPartition('persist:soundcloud-auth');
    await scSession.clearStorageData({ storages: ['cookies', 'localstorage'] });
  } catch {}
}

function createWindow() {
  const icon = createAppIcon();

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 980,
    minHeight: 650,
    title: 'SoundBridge — SoundCloud Desktop',
    backgroundColor: '#0e0e10',
    icon,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#141416',
      symbolColor: '#e5e5e5',
      height: 36,
    },
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${PORT}/?desktop=1`);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Handle mouse media keys & mouse side buttons (Back/Forward) when window is focused
  mainWindow.on('app-command', (_e, cmd) => {
    if (cmd === 'media-nexttrack' || cmd === 'browser-forward') {
      dispatchMediaControl('next');
    } else if (cmd === 'media-previoustrack' || cmd === 'browser-backward') {
      dispatchMediaControl('prev');
    } else if (cmd === 'media-play_pause') {
      dispatchMediaControl('toggle');
    } else if (cmd === 'media-play') {
      dispatchMediaControl('play');
    } else if (cmd === 'media-pause' || cmd === 'media-stop') {
      dispatchMediaControl('pause');
    }
  });

  if (!icon.isEmpty()) {
    tray = new Tray(icon.resize({ width: 16, height: 16 }));
    tray.setToolTip('SoundBridge — играет в фоне (кликни, чтобы открыть)');
    tray.setContextMenu(Menu.buildFromTemplate([
      {
        label: 'Открыть SoundBridge',
        click: () => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      { type: 'separator' },
      { label: '⏯ Пуск / Пауза', click: () => dispatchMediaControl('toggle') },
      { label: '⏭ Следующий трек', click: () => dispatchMediaControl('next') },
      { label: '⏮ Предыдущий трек', click: () => dispatchMediaControl('prev') },
      { type: 'separator' },
      {
        label: 'Выход (закрыть полностью)',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]));
    tray.on('click', () => {
      if (mainWindow) {
        if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
          mainWindow.focus();
        } else {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      }
    });
  }
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

async function restoreTokenFromElectronCookies() {
  try {
    const scSession = session.fromPartition('persist:soundcloud-auth');
    const cookies = await scSession.cookies.get({ name: 'oauth_token' });
    const match = cookies.find(c => c.value && c.value.length > 10 && c.domain.includes('soundcloud.com'));
    if (match && !sc.hasAuth()) {
      sc.saveAuth(match.value);
    }
  } catch {}
}

function registerGlobalMediaKeys() {
  try {
    globalShortcut.register('MediaNextTrack', () => dispatchMediaControl('next'));
    globalShortcut.register('MediaPreviousTrack', () => dispatchMediaControl('prev'));
    globalShortcut.register('MediaPlayPause', () => dispatchMediaControl('toggle'));
    globalShortcut.register('MediaStop', () => dispatchMediaControl('pause'));
  } catch (err) {
    console.warn('[MediaKeys] Could not register globalShortcut:', err.message);
  }
}

async function relaunchApp() {
  isQuitting = true;
  try { globalShortcut.unregisterAll(); } catch {}
  await stopServer();
  app.relaunch({ args: process.argv.slice(1) });
  app.exit(0);
}

app.whenReady().then(async () => {
  registerLoginHandlers(openSoundCloudLogin, clearSoundCloudSession, relaunchApp);
  await restoreTokenFromElectronCookies();
  try {
    await startServer(PORT);
  } catch (err) {
    if (err.code !== 'EADDRINUSE') {
      console.error('Server start error:', err);
    }
  }
  createWindow();
  registerGlobalMediaKeys();
});

app.on('will-quit', () => {
  try { globalShortcut.unregisterAll(); } catch {}
});

app.on('window-all-closed', () => {
  if (isQuitting) {
    stopServer();
    app.quit();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  stopServer();
});
