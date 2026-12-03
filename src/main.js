const { app, BrowserWindow, ipcMain, dialog, clipboard } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { DeviceService } = require('./device-service');
const { server, port, streams, serverReady } = require('./server');

const MAIN_WINDOW_SIZE = Object.freeze({ width: 1280, height: 720 });
const MAIN_WINDOW_STATE_PATH = () => path.join(app.getPath('userData'), 'main-window-state.json');
const INPUT_DIAGNOSTIC_PATH = () => path.join(app.getPath('userData'), 'input-diagnostics.log');
let rendererUrl;
let saveWindowSizeTimer;
const deviceWindows = new Map();
const touchScreenSizes = new Map();
const service = new DeviceService();
async function getTouchScreenSize(serial, session) {
  if (session?.meta?.width && session?.meta?.height) return { width: session.meta.width, height: session.meta.height };
  const cached = touchScreenSizes.get(serial);
  if (cached && Date.now() - cached.timestamp < 30000) return cached.size;
  const size = await service.getScreenSize(serial);
  touchScreenSizes.set(serial, { size, timestamp: Date.now() });
  return size;
}
function broadcastDeviceWindowState(serial, open) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('device-window-state', { serial, open });
  }
}
function logInputDiagnostic(record) {
  const entry = { time: new Date().toISOString(), ...record };
  const line = `${JSON.stringify(entry)}\n`;
  console.info(`[input-diagnostics] ${line.trim()}`);
  fs.appendFile(INPUT_DIAGNOSTIC_PATH(), line, () => {});
}
const diagnosticMonitors = new Map();
function monitorVideoAfterInput(serial, id) {
  const previous = diagnosticMonitors.get(serial);
  if (previous) { clearInterval(previous.interval); clearTimeout(previous.timeout); }
  const interval = setInterval(() => {
    const session = streams.sessions.get(serial);
    const now = Date.now();
    logInputDiagnostic({
      stage: 'server-video', id, serial,
      sessionExists: Boolean(session),
      closed: session?.closed ?? null,
      videoSocketDestroyed: session?.socket?.destroyed ?? null,
      controlWritable: session?.controlSocket?.writable ?? null,
      clients: session?.clients?.size ?? null,
      videoPackets: session?.videoPackets ?? null,
      packetAgeMs: session?.lastVideoPacketAt ? now - session.lastVideoPacketAt : null,
    });
  }, 250);
  const timeout = setTimeout(() => {
    clearInterval(interval);
    diagnosticMonitors.delete(serial);
  }, 6500);
  diagnosticMonitors.set(serial, { interval, timeout });
}
streams.onClipboard = (serial, text) => {
  logInputDiagnostic({ stage: 'phone-clipboard', serial, length: String(text).length });
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('devices:clipboard', { serial, text });
  }
};
streams.onDiagnostic = (record) => logInputDiagnostic(record);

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

app.whenReady().then(async () => {
  try {
    const activePort = await serverReady;
    rendererUrl = process.env.SCREENDOCK_DEV_SERVER || `http://127.0.0.1:${activePort}`;
  } catch (error) {
    dialog.showErrorBox('ScreenDock', `Unable to start local service: ${error.message}`);
    app.quit();
    return;
  }
  console.info(`[input-diagnostics] log=${INPUT_DIAGNOSTIC_PATH()}`);
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { streams.stopAll(); service.closeInputChannels(); });

ipcMain.handle('devices:list', () => service.listDevices());
ipcMain.handle('devices:screen-size', (_event, serial) => service.getScreenSize(serial));
ipcMain.handle('devices:connect-wifi', (_event, address) => service.connectWifi(address));
ipcMain.handle('devices:enable-wifi', (_event, payload) => service.enableWifi(payload.serial, payload.port));
ipcMain.handle('devices:pair-wifi', (_event, payload) => service.pairWifi(payload.pairingAddress, payload.pairingCode, payload.connectAddress));
ipcMain.handle('devices:touch', async (_event, payload) => {
  if (Array.isArray(payload.targets) && payload.targets.length) {
    const sourceWidth = Number(payload.sourceWidth) || 1;
    const sourceHeight = Number(payload.sourceHeight) || 1;
    const targets = [...new Set(payload.targets.filter((serial) => typeof serial === 'string' && serial))];
    const results = await Promise.allSettled(targets.map(async (serial) => {
      const session = streams.sessions.get(serial);
      const size = await getTouchScreenSize(serial, session);
      const x = Math.round(Number(payload.x) / sourceWidth * size.width);
      const y = Math.round(Number(payload.y) / sourceHeight * size.height);
      if (session && !session.closed) return streams.touch(serial, payload.action, x, y);
      return service.touch(serial, payload.action, x, y);
    }));
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length === results.length) throw failures[0].reason;
    return { ok: true, failedDevices: failures.length };
  }
  if (streams.sessions.has(payload.serial)) return streams.touch(payload.serial, payload.action, payload.x, payload.y);
  return service.touch(payload.serial, payload.action, payload.x, payload.y);
});
ipcMain.handle('devices:key', async (_event, payload) => {
  const startedAt = Date.now();
  const useScrcpy = streams.sessions.has(payload.serial);
  logInputDiagnostic({ stage: 'key-input-start', id: payload.diagnosticId, serial: payload.serial, keycode: payload.keycode, metaState: payload.metaState });
  try {
    const result = useScrcpy
      ? await streams.sendKeyStroke(payload.serial, payload.keycode, payload.metaState, payload.repeat || 0)
      : await service.keyEvent(payload.serial, payload.keycode, payload.metaState, payload.repeat || 0);
    logInputDiagnostic({ stage: useScrcpy ? 'scrcpy-key-complete' : 'adb-key-complete', id: payload.diagnosticId, serial: payload.serial, elapsedMs: Date.now() - startedAt });
    return result;
  } catch (error) {
    logInputDiagnostic({ stage: 'key-input-error', id: payload.diagnosticId, serial: payload.serial, elapsedMs: Date.now() - startedAt, error: error.message });
    throw error;
  }
});
ipcMain.handle('devices:text', async (_event, payload) => {
  if (streams.sessions.has(payload.serial)) return streams.sendText(payload.serial, payload.text);
  return service.typeText(payload.serial, payload.text);
});
ipcMain.handle('devices:adb-text', async (_event, payload) => {
  const startedAt = Date.now();
  logInputDiagnostic({ stage: 'adb-text-start', serial: payload.serial, length: String(payload.text ?? '').length });
  try {
    const result = await service.typeText(payload.serial, payload.text);
    logInputDiagnostic({ stage: 'adb-text-complete', serial: payload.serial, elapsedMs: Date.now() - startedAt, length: String(payload.text ?? '').length });
    return result;
  } catch (error) {
    logInputDiagnostic({ stage: 'adb-text-error', serial: payload.serial, elapsedMs: Date.now() - startedAt, error: error.message });
    throw error;
  }
});
ipcMain.handle('devices:clipboard-set', async (_event, payload) => {
  if (streams.sessions.has(payload.serial)) return streams.setClipboard(payload.serial, payload.text, payload.paste !== false);
  if (payload.paste !== false) return service.typeText(payload.serial, payload.text);
  return true;
});
ipcMain.handle('devices:clipboard-get', (_event, payload) => streams.requestClipboard(payload.serial, payload.copyKey));
ipcMain.handle('system:clipboard-read', () => clipboard.readText());
ipcMain.handle('system:clipboard-write', (_event, text) => new Promise((resolve) => {
  setImmediate(() => { clipboard.writeText(String(text ?? '')); resolve(true); });
}));
ipcMain.on('diagnostics:input', (_event, record) => {
  logInputDiagnostic(record);
  if (record?.stage === 'renderer-key-start' && record.serial) monitorVideoAfterInput(record.serial, record.id);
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
ipcMain.handle('app:stream-port', () => server.address()?.port || port);

ipcMain.handle('app:open-device-window', async (_event, serial) => {
  if (typeof serial !== 'string' || !serial.trim()) throw new Error('Device serial is required');
  const existing = deviceWindows.get(serial);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    broadcastDeviceWindowState(serial, true);
    return true;
  }
  const window = new BrowserWindow({
    width: 960,
    height: 640,
    minWidth: 160,
    minHeight: 105,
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
  window.once('closed', () => {
    deviceWindows.delete(serial);
    broadcastDeviceWindowState(serial, false);
  });
  broadcastDeviceWindowState(serial, true);
  await window.loadURL(`${rendererUrl}/?serial=${encodeURIComponent(serial)}`);
  return true;
});
ipcMain.handle('app:open-device-windows', () => [...deviceWindows.keys()]);
