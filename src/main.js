const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { DeviceService } = require('./device-service');
const { server, port, streams } = require('./server');

const MAIN_WINDOW_SIZE = Object.freeze({ width: 1280, height: 720 });
const MAIN_WINDOW_STATE_PATH = () => path.join(app.getPath('userData'), 'main-window-state.json');
const rendererUrl = process.env.SCREENDOCK_DEV_SERVER || `http://127.0.0.1:${port}`;
let saveWindowSizeTimer;
const deviceWindows = new Map();
const service = new DeviceService();

function watchMaximizeState(window) {
  const notifyMaximized = () => {
    if (!window.isDestroyed()) window.webContents.send('window:maximized-change', window.isMaximized());
  };
  window.on('maximize', notifyMaximized);
  window.on('unmaximize', notifyMaximized);
}

function loadMainWindowSize() {
  try {
    const saved = JSON.parse(fs.readFileSync(MAIN_WINDOW_STATE_PATH(), 'utf8'));
    if (Number.isInteger(saved.width) && Number.isInteger(saved.height)) {
      return { width: Math.max(960, saved.width), height: Math.max(600, saved.height) };
    }
  } catch { /* Use the first-run default when no valid window size has been saved. */ }
  return MAIN_WINDOW_SIZE;
}

function saveMainWindowSize(window) {
  if (window.isDestroyed() || window.isMaximized() || window.isMinimized()) return;
  const { width, height } = window.getBounds();
  fs.writeFileSync(MAIN_WINDOW_STATE_PATH(), JSON.stringify({ width, height }));
}

function createWindow() {
  const window = new BrowserWindow({
    ...loadMainWindowSize(),
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0b0f16',
    frame: false,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.loadURL(rendererUrl);
  if (process.env.SCREENDOCK_DEV_SERVER) {
    window.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      console.log(`[renderer:${level}] ${message} (${sourceId}:${line})`);
    });
    window.webContents.on('render-process-gone', (_event, details) => console.error('Renderer process exited:', details));
    window.webContents.on('did-fail-load', (_event, code, description, url) => console.error(`Renderer load failed: ${code} ${description} ${url}`));
  }
  watchMaximizeState(window);
  window.on('resize', () => {
    clearTimeout(saveWindowSizeTimer);
    saveWindowSizeTimer = setTimeout(() => saveMainWindowSize(window), 250);
  });
  window.on('close', () => {
    clearTimeout(saveWindowSizeTimer);
    saveMainWindowSize(window);
  });
  window.once('ready-to-show', () => window.show());
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => streams.stopAll());

ipcMain.handle('devices:list', () => service.listDevices());
ipcMain.handle('devices:screen-size', (_event, serial) => service.getScreenSize(serial));
ipcMain.handle('devices:connect-wifi', (_event, address) => service.connectWifi(address));
ipcMain.handle('devices:disconnect-wifi', (_event, serial) => service.disconnectWifi(serial));
ipcMain.handle('devices:enable-wifi', (_event, payload) => service.enableWifi(payload.serial, payload.port));
ipcMain.handle('devices:pair-wifi', (_event, payload) => service.pairWifi(payload.pairingAddress, payload.pairingCode, payload.connectAddress));
ipcMain.handle('devices:tap', (_event, payload) => service.tap(payload.serial, payload.x, payload.y));
ipcMain.handle('devices:swipe', (_event, payload) => service.swipe(payload.serial, payload.x1, payload.y1, payload.x2, payload.y2, payload.duration));
ipcMain.handle('devices:touch', async (_event, payload) => {
  if (streams.sessions.has(payload.serial)) return streams.touch(payload.serial, payload.action, payload.x, payload.y);
  return service.touch(payload.serial, payload.action, payload.x, payload.y);
});
ipcMain.handle('devices:resolution', (_event, payload) => service.setResolution(payload.serial, payload.width, payload.height));
ipcMain.on('window:minimize', (event) => BrowserWindow.fromWebContents(event.sender)?.minimize());
ipcMain.on('window:close', (event) => BrowserWindow.fromWebContents(event.sender)?.close());
ipcMain.handle('window:toggle-maximize', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed()) return false;
  if (window.isMaximized()) window.unmaximize();
  else window.maximize();
  return window.isMaximized();
});
ipcMain.handle('window:is-maximized', (event) => BrowserWindow.fromWebContents(event.sender)?.isMaximized() || false);
ipcMain.handle('app:open-adb-help', async () => {
  await dialog.showMessageBox({
    type: 'info',
    title: 'ADB connection',
    message: 'USB: enable USB debugging and accept the device prompt. Wi-Fi: run adb tcpip 5555 once, then enter the phone IP:5555 here.',
  });
});

ipcMain.handle('app:open-device-window', async (_event, serial) => {
  if (typeof serial !== 'string' || !serial.trim()) throw new Error('Device serial is required');
  const existing = deviceWindows.get(serial);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return true;
  }
  const window = new BrowserWindow({
    width: 960,
    height: 640,
    minWidth: 640,
    minHeight: 420,
    backgroundColor: '#0b0f16',
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  watchMaximizeState(window);
  deviceWindows.set(serial, window);
  window.once('closed', () => deviceWindows.delete(serial));
  await window.loadURL(`${rendererUrl}/?serial=${encodeURIComponent(serial)}`);
  return true;
});
