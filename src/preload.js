const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('screenMirror', {
  listDevices: () => ipcRenderer.invoke('devices:list'),
  getScreenSize: (serial) => ipcRenderer.invoke('devices:screen-size', serial),
  connectWifi: (address) => ipcRenderer.invoke('devices:connect-wifi', address),
  disconnectWifi: (serial) => ipcRenderer.invoke('devices:disconnect-wifi', serial),
  enableWifi: (payload) => ipcRenderer.invoke('devices:enable-wifi', payload),
  pairWifi: (payload) => ipcRenderer.invoke('devices:pair-wifi', payload),
  tap: (payload) => ipcRenderer.invoke('devices:tap', payload),
  swipe: (payload) => ipcRenderer.invoke('devices:swipe', payload),
  touch: (payload) => ipcRenderer.invoke('devices:touch', payload),
  setResolution: (payload) => ipcRenderer.invoke('devices:resolution', payload),
  openAdbHelp: () => ipcRenderer.invoke('app:open-adb-help'),
  openDeviceWindow: (serial) => ipcRenderer.invoke('app:open-device-window', serial),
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
