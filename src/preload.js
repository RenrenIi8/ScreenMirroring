const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('screenMirror', {
  listDevices: () => ipcRenderer.invoke('devices:list'),
  getScreenSize: (serial) => ipcRenderer.invoke('devices:screen-size', serial),
  connectWifi: (address) => ipcRenderer.invoke('devices:connect-wifi', address),
  enableWifi: (payload) => ipcRenderer.invoke('devices:enable-wifi', payload),
  pairWifi: (payload) => ipcRenderer.invoke('devices:pair-wifi', payload),
  touch: (payload) => ipcRenderer.invoke('devices:touch', payload),
  sendKey: (payload) => ipcRenderer.invoke('devices:key', payload),
  sendText: (payload) => ipcRenderer.invoke('devices:text', payload),
  sendAdbText: (payload) => ipcRenderer.invoke('devices:adb-text', payload),
  setClipboard: (payload) => ipcRenderer.invoke('devices:clipboard-set', payload),
  getClipboard: (serial, copyKey = 1) => ipcRenderer.invoke('devices:clipboard-get', { serial, copyKey }),
  readClipboard: () => ipcRenderer.invoke('system:clipboard-read'),
  writeClipboard: (text) => ipcRenderer.invoke('system:clipboard-write', String(text ?? '')),
  onClipboard: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('devices:clipboard', handler);
    return () => ipcRenderer.removeListener('devices:clipboard', handler);
  },
  logInputDiagnostic: (record) => ipcRenderer.send('diagnostics:input', record),
  setResolution: (payload) => ipcRenderer.invoke('devices:resolution', payload),
  getStreamPort: () => ipcRenderer.invoke('app:stream-port'),
  openDeviceWindow: (serial) => ipcRenderer.invoke('app:open-device-window', serial),
  getOpenDeviceWindows: () => ipcRenderer.invoke('app:open-device-windows'),
  onDeviceWindowState: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('device-window-state', handler);
    return () => ipcRenderer.removeListener('device-window-state', handler);
  },
  windowControls: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximizedChange: (listener) => {
      const handler = (_event, maximized) => listener(maximized);
      ipcRenderer.on('window:maximized-change', handler);
      return () => ipcRenderer.removeListener('window:maximized-change', handler);
    },
  },
});
