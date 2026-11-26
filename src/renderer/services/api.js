const request = async (url, payload, method = 'POST') => {
  const response = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
};

export const api = window.screenMirror || {
  listDevices: () => request('/api/devices', undefined, 'GET'),
  getScreenSize: (serial) => request(`/api/screen-size?serial=${encodeURIComponent(serial)}`, undefined, 'GET'),
  connectWifi: (address) => request('/api/connect', { address }),
  enableWifi: (payload) => request('/api/enable-wifi', payload),
  pairWifi: (payload) => request('/api/pair', payload),
  touch: (payload) => request('/api/touch', payload),
  setResolution: (payload) => request('/api/resolution', payload),
  openDeviceWindow: (serial) => window.open(`/?serial=${encodeURIComponent(serial)}`, '_blank'),
  openAdbHelp: () => window.alert('USB: enable USB debugging and accept the device prompt. Wi-Fi: use the connection dialog.'),
};

export const isWifiDevice = (device) => device.transport === 'wifi'
  || /_adb-tls-(?:connect|pair)\._tcp/i.test(device.serial)
  || /^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(device.serial);

