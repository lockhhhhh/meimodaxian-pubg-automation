'use strict';

/**
 * 魅魔大仙 · PUBG AUTOMATION — Electron 主进程
 * 负责：无边框窗口、系统托盘、全局热键、文件保存对话框、系统通知，
 * 以及 PUBG 外部自动化引擎（GDI 截屏 + Windows OCR + 系统输入）的生命周期与 IPC。
 */

const {
  app, BrowserWindow, Menu, Tray, nativeImage, ipcMain, dialog,
  globalShortcut, Notification
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { PubgEngine } = require('./pubg-engine.cjs');
const { AppUpdater, resolveUpdateConfig } = require('./updater.cjs');

const APP_NAME = '魅魔大仙';
const APP_ID = 'com.meimodaxian.pubgautomation';
const ROOT = path.join(__dirname, '..');
const INDEX_PATH = path.join(ROOT, 'index.html');
const INDEX_URL = pathToFileURL(INDEX_PATH).href;
const ICON_PATH = app.isPackaged
  ? path.join(process.resourcesPath, 'icon.ico')
  : path.join(ROOT, 'assets', 'icon.ico');
const HOTKEY_ACTIONS = ['start', 'stop', 'supply', 'capture', 'panel', 'switch'];

// 测试或便携运行时可以用环境变量隔离用户数据，不污染正式配置。
if (process.env.MEIMO_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.MEIMO_USER_DATA));
}

let mainWindow = null;
let tray = null;
let allowClose = false;
let isQuitting = false;
let hotkeysSuspended = false;
let latestHotkeys = {};
let zoomTimer = null;
const registeredAccelerators = new Set();
let engine = null;
let lastFrameDataUrl = null;
let frameSerial = 0;
let updater = null;
let updateAutoTimer = null;
let updateInterval = null;

function isFromMainWindow(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
}

function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function frameImageDataUrl(filePath) {
  if (!filePath) return '';
  try {
    const image = nativeImage.createFromPath(filePath);
    if (image.isEmpty()) return '';
    const size = image.getSize();
    const width = Math.min(720, size.width || 720);
    const preview = width < (size.width || width) ? image.resize({ width, quality: 'good' }) : image;
    return preview.toDataURL();
  } catch (error) {
    console.warn('[engine:frame] 生成预览图失败：', error.message);
    return '';
  }
}

function createEngine() {
  if (engine) return engine;
  engine = new PubgEngine({ dataDir: app.getPath('userData') });

  engine.on('status', (status) => sendToRenderer('engine:status', status));
  engine.on('stats', (stats) => sendToRenderer('engine:stats', stats));
  engine.on('log', (entry) => sendToRenderer('engine:log', entry));
  engine.on('frame', (frame) => {
    frameSerial += 1;
    const dataUrl = frameImageDataUrl(frame.path);
    if (dataUrl) lastFrameDataUrl = dataUrl;
    sendToRenderer('engine:frame', {
      serial: frameSerial,
      at: frame.at,
      width: frame.width,
      height: frame.height,
      brightness: frame.brightness,
      foreground: frame.foreground,
      state: frame.state,
      detected: frame.detected,
      stateLabel: frame.stateLabel || '',
      lines: Array.isArray(frame.lines) ? frame.lines.slice(0, 8) : [],
      target: frame.target || null,
      actionTaken: frame.actionTaken || null,
      selectedKey: frame.selectedKey || null,
      dataUrl
    });
  });
  return engine;
}

function createUpdater() {
  if (updater) return updater;
  const config = resolveUpdateConfig(process.env, ROOT);
  updater = new AppUpdater({
    currentVersion: app.getVersion(),
    userDataPath: app.getPath('userData'),
    config,
    allowInsecure: config.allowInsecure,
    isPackaged: app.isPackaged,
    autoCheck: process.env.MEIMO_UPDATE_DISABLE_AUTO !== '1',
    onState: (state) => sendToRenderer('updater:state', state),
    onLog: (entry) => {
      const level = entry.level === 'warn' ? 'warn' : 'info';
      console.log(`[updater:${level}] ${entry.message}`);
    },
    onInstallLaunched: () => {
      // 静默安装器已启动：跳过关闭确认，停止外部自动化引擎后让出旧版本文件。
      isQuitting = true;
      allowClose = true;
      stopEngineSync();
      app.quit();
    }
  });
  return updater;
}

function scheduleUpdateChecks() {
  if (!updater || process.env.MEIMO_UPDATE_DISABLE_AUTO === '1') return;
  const rawDelay = Number(process.env.MEIMO_UPDATE_AUTO_DELAY_MS);
  const delay = Number.isFinite(rawDelay) ? Math.max(250, rawDelay) : 4200;
  const runAutoCheck = () => {
    if (!updater) return;
    const status = updater.getState().status;
    if (!['idle', 'up-to-date', 'error'].includes(status)) return;
    updater.checkForUpdates({ manual: false }).catch((error) => {
      console.warn('[updater] 自动检查异常：', error.message);
    });
  };
  clearTimeout(updateAutoTimer);
  clearInterval(updateInterval);
  updateAutoTimer = setTimeout(runAutoCheck, delay);
  const intervalMs = Math.max(1, Number(updater.config.checkIntervalHours) || 6) * 60 * 60 * 1000;
  updateInterval = setInterval(runAutoCheck, intervalMs);
}

function stopEngineSync() {
  if (!engine) return;
  try {
    const pending = engine.stop();
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch (error) {
    console.warn('[engine] 退出时停止引擎失败：', error.message);
  }
}

function applyDesktopZoom() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [width, height] = mainWindow.getContentSize();
  // 以 840×560 为设计基准：窗口放大时等比提高缩放，最大化也能保持清晰比例。
  const factor = Math.max(1, Math.min(width / 840, height / 560, 2.6));
  mainWindow.webContents.setZoomFactor(Number(factor.toFixed(3)));
}

function scheduleDesktopZoom() {
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(applyDesktopZoom, 60);
}

function sendMaximizedState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  sendToRenderer('window:maximized', Boolean(mainWindow.isMaximized()));
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
  sendToRenderer('window:panel-restored');
}

function requestCloseFromMain() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    isQuitting = true;
    allowClose = true;
    app.quit();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
  sendToRenderer('window:close-requested');
}

function createTray() {
  if (process.env.MEIMO_NO_TRAY === '1') return;
  try {
    const trayIcon = nativeImage.createFromPath(ICON_PATH).resize({ width: 20, height: 20 });
    tray = new Tray(trayIcon);
    tray.setToolTip(`${APP_NAME} · PUBG AUTOMATION`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主面板', click: () => showMainWindow() },
      {
        label: '隐藏到托盘',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
        }
      },
      { type: 'separator' },
      { label: '退出程序', click: () => requestCloseFromMain() }
    ]));
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  } catch (error) {
    console.warn('[tray] 系统托盘初始化失败：', error.message);
  }
}

// ───────────────────────────── 全局热键 ─────────────────────────────

function unregisterAllHotkeys() {
  for (const accelerator of registeredAccelerators) {
    try { globalShortcut.unregister(accelerator); } catch (error) { /* noop */ }
  }
  registeredAccelerators.clear();
}

function toElectronAccelerator(combo) {
  if (typeof combo !== 'string') return null;
  const trimmed = combo.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('+');
  if (parts.some((part) => !part)) return null;
  const modifiers = [];
  let key = null;
  for (const part of parts) {
    if (part === 'Ctrl' || part === 'Control') modifiers.push('CommandOrControl');
    else if (part === 'Alt') modifiers.push('Alt');
    else if (part === 'Shift') modifiers.push('Shift');
    else if (part === 'Meta' || part === 'Super') modifiers.push('Super');
    else if (part === 'Command' || part === 'Cmd') modifiers.push('Command');
    else if (part === 'CommandOrControl' || part === 'CmdOrCtrl') modifiers.push('CommandOrControl');
    else key = part;
  }
  if (!key) return null;
  return [...modifiers, key].join('+');
}

function handleGlobalHotkey(action) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (action === 'panel') {
    if (!mainWindow.isVisible() || mainWindow.isMinimized()) {
      showMainWindow();
      return;
    }
    sendToRenderer('hotkey:triggered', action);
    return;
  }
  sendToRenderer('hotkey:triggered', action);
}

function registerHotkeys(map) {
  unregisterAllHotkeys();
  if (hotkeysSuspended) return [];
  const used = new Set();
  for (const action of HOTKEY_ACTIONS) {
    const combo = map && map[action];
    if (!combo) continue;
    const accelerator = toElectronAccelerator(combo);
    if (!accelerator || used.has(accelerator)) continue;
    used.add(accelerator);
    try {
      if (globalShortcut.register(accelerator, () => handleGlobalHotkey(action))) {
        registeredAccelerators.add(accelerator);
      } else {
        console.warn(`[hotkeys] 注册失败（可能被其他程序占用）：${accelerator}`);
      }
    } catch (error) {
      console.warn(`[hotkeys] 无效快捷键 ${accelerator}：${error.message}`);
    }
  }
  return [...registeredAccelerators];
}

// ───────────────────────────── IPC ─────────────────────────────

function registerIpc() {
  ipcMain.on('window:minimize', (event) => {
    if (isFromMainWindow(event) && mainWindow) mainWindow.minimize();
  });
  ipcMain.on('window:toggle-maximize', (event) => {
    if (!isFromMainWindow(event) || !mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('window:request-close', (event) => {
    if (isFromMainWindow(event)) requestCloseFromMain();
  });
  ipcMain.on('window:confirm-close', (event) => {
    if (!isFromMainWindow(event)) return;
    stopEngineSync();
    allowClose = true;
    isQuitting = true;
    app.quit();
  });
  ipcMain.handle('window:is-maximized', (event) => {
    return Boolean(isFromMainWindow(event) && mainWindow && mainWindow.isMaximized());
  });
  ipcMain.handle('window:get-state', (event) => {
    if (!isFromMainWindow(event) || !mainWindow) return null;
    return {
      maximized: mainWindow.isMaximized(),
      minimized: mainWindow.isMinimized(),
      visible: mainWindow.isVisible(),
      fullscreen: mainWindow.isFullScreen()
    };
  });

  ipcMain.on('hotkeys:update', (event, map) => {
    if (!isFromMainWindow(event) || !map || typeof map !== 'object') return;
    latestHotkeys = {};
    for (const action of HOTKEY_ACTIONS) {
      if (typeof map[action] === 'string' || map[action] === null) latestHotkeys[action] = map[action];
    }
    registerHotkeys(latestHotkeys);
  });
  ipcMain.on('hotkeys:recording', (event, recording) => {
    if (!isFromMainWindow(event)) return;
    hotkeysSuspended = Boolean(recording);
    if (hotkeysSuspended) unregisterAllHotkeys();
    else registerHotkeys(latestHotkeys);
  });
  ipcMain.handle('hotkeys:get', (event) => {
    if (!isFromMainWindow(event)) return [];
    return [...registeredAccelerators];
  });

  ipcMain.handle('file:save', async (event, payload) => {
    if (!isFromMainWindow(event) || !mainWindow) return { saved: false };
    const content = payload && typeof payload.content === 'string' ? payload.content : '';
    if (content.length > 8 * 1024 * 1024) return { saved: false, error: '内容过大' };
    const rawName = payload && typeof payload.defaultName === 'string' ? payload.defaultName : 'export.txt';
    const defaultName = path.basename(rawName).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || 'export.txt';
    let filters = [];
    if (Array.isArray(payload && payload.filters)) {
      filters = payload.filters
        .filter((item) => item && typeof item.name === 'string' && Array.isArray(item.extensions))
        .map((item) => ({
          name: item.name.slice(0, 40),
          extensions: item.extensions.filter((ext) => typeof ext === 'string' && /^[a-z0-9]+$/i.test(ext)).slice(0, 6)
        }))
        .filter((item) => item.extensions.length);
    }
    if (!filters.length) {
      const ext = path.extname(defaultName).replace('.', '') || 'txt';
      filters = [{ name: '文件', extensions: [ext] }];
    }
    // 仅开发测试：未打包且显式提供测试目录时，跳过原生对话框直接落盘。
    if (!app.isPackaged && process.env.MEIMO_TEST_SAVE_DIR) {
      try {
        const testDir = path.resolve(process.env.MEIMO_TEST_SAVE_DIR);
        await fs.promises.mkdir(testDir, { recursive: true });
        const filePath = path.join(testDir, defaultName);
        await fs.promises.writeFile(filePath, content, 'utf8');
        return { saved: true, filePath, test: true };
      } catch (error) {
        return { saved: false, error: error.message };
      }
    }
    try {
      const result = await dialog.showSaveDialog(mainWindow, {
        title: '保存文件',
        defaultPath: path.join(app.getPath('documents'), defaultName),
        filters,
        properties: ['createDirectory', 'showOverwriteConfirmation']
      });
      if (result.canceled || !result.filePath) return { saved: false, canceled: true };
      await fs.promises.writeFile(result.filePath, content, 'utf8');
      return { saved: true, filePath: result.filePath };
    } catch (error) {
      console.warn('[file:save] 保存失败：', error.message);
      return { saved: false, error: error.message };
    }
  });

  ipcMain.handle('app:notify', (event, payload) => {
    if (!isFromMainWindow(event)) return { shown: false };
    if (!Notification.isSupported()) return { shown: false };
    try {
      const title = payload && typeof payload.title === 'string' ? payload.title.slice(0, 80) : APP_NAME;
      const body = payload && typeof payload.body === 'string' ? payload.body.slice(0, 300) : '';
      // 仅开发测试：未打包时允许跳过真实系统通知，避免自动化测试打扰桌面。
      if (!app.isPackaged && process.env.MEIMO_TEST_NOTIFY_STUB === '1') {
        console.log(`[notify:test-stub] ${title} | ${body}`);
        return { shown: true, simulated: true };
      }
      const notification = new Notification({ title, body, icon: ICON_PATH });
      notification.on('click', () => showMainWindow());
      notification.show();
      return { shown: true };
    } catch (error) {
      console.warn('[notify] 系统通知发送失败：', error.message);
      return { shown: false };
    }
  });

  ipcMain.handle('app:info', (event) => {
    if (!isFromMainWindow(event)) return null;
    return {
      name: APP_NAME,
      version: app.getVersion(),
      platform: process.platform,
      packaged: app.isPackaged,
      updated: process.argv.includes('--updated')
    };
  });

  // ── 在线更新（GitHub 镜像检查、下载、校验、静默覆盖安装） ────────────
  ipcMain.handle('updater:get-state', (event) => {
    if (!isFromMainWindow(event) || !updater) return null;
    return updater.getState();
  });
  ipcMain.handle('updater:check', async (event) => {
    if (!isFromMainWindow(event) || !updater) return null;
    return updater.checkForUpdates({ manual: true });
  });
  ipcMain.handle('updater:download', async (event) => {
    if (!isFromMainWindow(event) || !updater) return null;
    return updater.downloadUpdate();
  });
  ipcMain.handle('updater:cancel-download', (event) => {
    if (!isFromMainWindow(event) || !updater) return false;
    return updater.cancelUpdateDownload();
  });
  ipcMain.handle('updater:install', async (event) => {
    if (!isFromMainWindow(event) || !updater) return { ok: false, error: '更新服务尚未就绪' };
    return updater.installUpdate();
  });

  // ── PUBG 外部自动化引擎 ────────────────────────────────────────────
  ipcMain.handle('engine:start', async (event, settings) => {
    if (!isFromMainWindow(event)) return null;
    const instance = createEngine();
    if (settings && typeof settings === 'object') {
      const numericKeys = [
        'loopDelayMs', 'discoveryDelayMs', 'actionCooldownMs',
        'workerCallTimeoutMs', 'snapshotTimeoutMs', 'attachDelayMs'
      ];
      for (const key of numericKeys) {
        const value = Number(settings[key]);
        if (Number.isFinite(value)) {
          const min = key === 'loopDelayMs' ? 450 : key === 'discoveryDelayMs' ? 900 : 200;
          const max = key === 'discoveryDelayMs' ? 10000 : 30000;
          instance.settings[key] = Math.max(min, Math.min(max, Math.round(value)));
        }
      }
    }
    lastFrameDataUrl = null;
    const status = await instance.start();
    return { status, stats: instance.getStats() };
  });

  ipcMain.handle('engine:stop', async (event) => {
    if (!isFromMainWindow(event)) return null;
    if (!engine) return { status: null, stats: null };
    const status = await engine.stop();
    return { status, stats: engine.getStats() };
  });

  ipcMain.handle('engine:status', (event) => {
    if (!isFromMainWindow(event)) return null;
    if (!engine) createEngine();
    return { status: engine.getStatus(), stats: engine.getStats(), hasFrameImage: Boolean(lastFrameDataUrl) };
  });

  ipcMain.handle('engine:stats', (event) => {
    if (!isFromMainWindow(event)) return null;
    if (!engine) createEngine();
    return engine.getStats();
  });

  ipcMain.handle('engine:probe', async (event) => {
    if (!isFromMainWindow(event)) return null;
    const instance = createEngine();
    try {
      return { ok: true, ...(await instance.probe()) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('engine:capture', async (event) => {
    if (!isFromMainWindow(event)) return null;
    const instance = createEngine();
    try {
      const capture = await instance.captureOnce();
      const dataUrl = frameImageDataUrl(capture.path);
      lastFrameDataUrl = dataUrl || lastFrameDataUrl;
      return { ok: true, capture: { ...capture, dataUrl } };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
}

// ───────────────────────────── 主窗口 ─────────────────────────────

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 840,
    height: 560,
    minWidth: 840,
    minHeight: 560,
    show: false,
    frame: false,
    title: APP_NAME,
    icon: ICON_PATH,
    backgroundColor: '#fcfcfc',
    resizable: true,
    maximizable: true,
    minimizable: true,
    fullscreenable: true,
    autoHideMenuBar: true,
    roundedCorners: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
      backgroundThrottling: false,
      devTools: true
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(INDEX_PATH);

  mainWindow.once('ready-to-show', () => {
    applyDesktopZoom();
    mainWindow.show();
    sendMaximizedState();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    // 页面刷新或异常重载后，恢复被“录制热键”暂停的全局快捷键。
    if (hotkeysSuspended) {
      hotkeysSuspended = false;
      registerHotkeys(latestHotkeys);
    }
    applyDesktopZoom();
    sendMaximizedState();
  });

  mainWindow.on('resize', scheduleDesktopZoom);
  mainWindow.on('maximize', () => {
    scheduleDesktopZoom();
    sendMaximizedState();
  });
  mainWindow.on('unmaximize', () => {
    scheduleDesktopZoom();
    sendMaximizedState();
  });
  mainWindow.on('enter-full-screen', sendMaximizedState);
  mainWindow.on('leave-full-screen', sendMaximizedState);
  mainWindow.on('restore', sendMaximizedState);

  mainWindow.on('close', (event) => {
    if (allowClose || isQuitting) return;
    event.preventDefault();
    requestCloseFromMain();
  });

  mainWindow.on('session-end', () => {
    allowClose = true;
    isQuitting = true;
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ───────────────────────────── 应用生命周期 ─────────────────────────────

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (isQuitting) return;
    showMainWindow();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    Menu.setApplicationMenu(null);
    createEngine();
    createUpdater();
    registerIpc();

    // 阻止页面弹出新窗口或跳转到外部地址。
    app.on('web-contents-created', (_event, contents) => {
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-attach-webview', (event) => event.preventDefault());
      contents.on('will-navigate', (event, url) => {
        if (url !== INDEX_URL) event.preventDefault();
      });
    });

    createMainWindow();
    createTray();
    scheduleUpdateChecks();
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  allowClose = true;
  clearTimeout(zoomTimer);
  clearTimeout(updateAutoTimer);
  clearInterval(updateInterval);
  updater && updater.dispose();
  stopEngineSync();
  if (tray) {
    try { tray.destroy(); } catch (error) { /* noop */ }
    tray = null;
  }
});

app.on('will-quit', () => {
  unregisterAllHotkeys();
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  app.quit();
});
