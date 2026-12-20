'use strict';

/**
 * 仅向页面暴露白名单内的桌面能力，页面保持 contextIsolation 与 sandbox。
 */
const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, handler, transform = (value) => value) {
  if (typeof handler !== 'function') return () => {};
  const listener = (_event, value) => handler(transform(value));
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('meimoDesktop', Object.freeze({
  isDesktop: true,
  platform: process.platform,
  versions: Object.freeze({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }),

  // 窗口控制
  minimize: () => ipcRenderer.send('window:minimize'),
  toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
  requestClose: () => ipcRenderer.send('window:request-close'),
  confirmClose: () => ipcRenderer.send('window:confirm-close'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  getWindowState: () => ipcRenderer.invoke('window:get-state'),
  onMaximizedChanged: (handler) => subscribe('window:maximized', handler, Boolean),
  onCloseRequested: (handler) => subscribe('window:close-requested', handler, () => undefined),
  onPanelRestored: (handler) => subscribe('window:panel-restored', handler, () => undefined),

  // 全局热键
  updateHotkeys: (hotkeys) => ipcRenderer.send('hotkeys:update', hotkeys),
  setHotkeyRecording: (recording) => ipcRenderer.send('hotkeys:recording', Boolean(recording)),
  getRegisteredHotkeys: () => ipcRenderer.invoke('hotkeys:get'),
  onHotkeyTriggered: (handler) => subscribe('hotkey:triggered', handler),

  // 本地能力
  saveFile: (payload) => ipcRenderer.invoke('file:save', payload),
  notify: (title, body) => ipcRenderer.invoke('app:notify', { title, body }),
  getAppInfo: () => ipcRenderer.invoke('app:info'),

  // 在线更新：检查 → 经 GitHub 镜像下载 → 校验 → 静默覆盖安装并重启
  getUpdateState: () => ipcRenderer.invoke('updater:get-state'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  cancelUpdateDownload: () => ipcRenderer.invoke('updater:cancel-download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdateState: (handler) => subscribe('updater:state', handler),

  // PUBG 外部自动化引擎（GDI 截屏 + Windows OCR + 系统输入）
  startEngine: (settings) => ipcRenderer.invoke('engine:start', settings || {}),
  stopEngine: () => ipcRenderer.invoke('engine:stop'),
  getEngineStatus: () => ipcRenderer.invoke('engine:status'),
  getEngineStats: () => ipcRenderer.invoke('engine:stats'),
  probePubg: () => ipcRenderer.invoke('engine:probe'),
  capturePubg: () => ipcRenderer.invoke('engine:capture'),
  onEngineStatus: (handler) => subscribe('engine:status', handler),
  onEngineStats: (handler) => subscribe('engine:stats', handler),
  onEngineLog: (handler) => subscribe('engine:log', handler),
  onEngineFrame: (handler) => subscribe('engine:frame', handler)
}));
