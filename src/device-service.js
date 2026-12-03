const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');

function findAdbPath() {
  const bundled = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const candidates = [
    ...(process.resourcesPath ? [path.join(process.resourcesPath, 'vendor', bundled)] : []),
    path.join(__dirname, '..', 'vendor', bundled),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[candidates.length - 1];
}

function run(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, ...options });
    const stdout = [];
    const stderr = [];
    child.stdout?.on('data', (chunk) => stdout.push(chunk));
    child.stderr?.on('data', (chunk) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      const output = Buffer.concat(stdout);
      const error = Buffer.concat(stderr).toString('utf8');
      if (code !== 0) {
        const err = new Error(error.trim() || `Command failed with code ${code}`);
        err.code = code;
        reject(err);
        return;
      }
      resolve({ output, text: output.toString('utf8'), error });
    });
  });
}

function parseDevices(text) {
  const devices = text
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial, state, ...properties] = line.split(/\s+/);
      const props = Object.fromEntries(properties.map((item) => {
        const index = item.indexOf(':');
        return index === -1 ? [item, true] : [item.slice(0, index), item.slice(index + 1)];
      }));
      const mdnsAlias = /_adb-tls-(?:connect|pair)\._tcp/i.test(serial);
      const wifi = mdnsAlias || serial.includes(':') || serial.startsWith('10.') || serial.startsWith('192.168.') || serial.startsWith('172.');
      return {
        serial,
        state,
        transport: wifi ? 'wifi' : 'usb',
        mdnsAlias,
        model: props.model || props.device || serial,
        product: props.product || '',
        device: props.device || '',
        connectedAt: new Date().toISOString(),
      };
    });
  // ADB can expose the same wireless-debugging device twice: once by its IP
  // address and once by its mDNS service name. Keep the IP entry when both
  // records identify the same phone, while retaining an alias-only device.
  return devices.filter((device) => !device.mdnsAlias || !devices.some((candidate) => candidate !== device && !candidate.mdnsAlias && candidate.state === device.state && candidate.model === device.model && candidate.product === device.product));
}

function normalizeWifiAddress(address, defaultPort = 5555) {
  let value = String(address || '').trim().replace(/^https?:\/\//i, '').replace(/\s+/g, '');
  if (!value) throw new Error('Wi-Fi address is required');
  if (value.startsWith('[') && value.includes(']')) return value;
  if (value.includes(':')) return value;
  return `${value}:${defaultPort}`;
}

function commandMessage(result) {
  return `${result.text || ''}\n${result.error || ''}`.trim();
}

function parseScreenSize(text) {
  const lines = String(text || '').split(/\r?\n/);
  const candidate = lines.find((line) => /Physical\s+size:/i.test(line)) || lines.find((line) => /Override\s+size:/i.test(line));
  const match = candidate?.match(/(\d+)x(\d+)/i);
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

function extractIp(text) {
  const value = String(text || '');
  const isPrivate = (item) => {
    const octets = item.split('.').map(Number);
    const valid = octets.every((octet) => octet >= 0 && octet <= 255);
    const privateRange = octets[0] === 10 || (octets[0] === 192 && octets[1] === 168) || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31);
    return valid && privateRange && item !== '127.0.0.1';
  };
  const source = value.match(/\bsrc\s+((?:\d{1,3}\.){3}\d{1,3})/i)?.[1];
  if (source && isPrivate(source)) return source;
  const inet = value.match(/\binet\s+((?:\d{1,3}\.){3}\d{1,3})/i)?.[1];
  if (inet && isPrivate(inet)) return inet;
  const candidates = value.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [];
  return candidates.find(isPrivate) || null;
}

function parseMdnsConnectAddress(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!/_adb-tls-connect\._tcp\.?/i.test(line)) continue;
    const address = line.match(/(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}|\[[0-9a-f:]+\]:\d{1,5}/i)?.[0];
    if (address) return address;
  }
  return null;
}

const INPUT_KEY_NAMES = new Map([
  [3, 'KEYCODE_HOME'], [4, 'KEYCODE_BACK'], [57, 'KEYCODE_ALT_LEFT'], [59, 'KEYCODE_SHIFT_LEFT'],
  [61, 'KEYCODE_TAB'], [62, 'KEYCODE_SPACE'], [66, 'KEYCODE_ENTER'], [67, 'KEYCODE_DEL'],
  [92, 'KEYCODE_PAGE_UP'], [93, 'KEYCODE_PAGE_DOWN'], [111, 'KEYCODE_ESCAPE'], [112, 'KEYCODE_FORWARD_DEL'],
  [113, 'KEYCODE_CTRL_LEFT'], [117, 'KEYCODE_META_LEFT'], [123, 'KEYCODE_MOVE_END'],
  [19, 'KEYCODE_DPAD_UP'], [20, 'KEYCODE_DPAD_DOWN'], [21, 'KEYCODE_DPAD_LEFT'], [22, 'KEYCODE_DPAD_RIGHT'],
]);
for (let index = 0; index < 26; index += 1) INPUT_KEY_NAMES.set(29 + index, `KEYCODE_${String.fromCharCode(65 + index)}`);
for (let index = 0; index < 10; index += 1) INPUT_KEY_NAMES.set(index === 0 ? 7 : 7 + index, `KEYCODE_${index}`);

function adbHostCommand(command, host = '127.0.0.1', port = 5037) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const request = `${command.length.toString(16).padStart(4, '0')}${command}`;
    let buffer = Buffer.alloc(0);
    let expected = null;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setTimeout(1500, () => finish(new Error('ADB server timeout')));
    socket.on('error', (error) => finish(error));
    socket.on('connect', () => socket.write(request));
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 4) return;
      const status = buffer.subarray(0, 4).toString('ascii');
      if (status !== 'OKAY') return finish(new Error(`ADB server rejected ${command}`));
      if (expected === null) {
        if (buffer.length < 8) return;
        expected = Number.parseInt(buffer.subarray(4, 8).toString('ascii'), 16);
        buffer = buffer.subarray(8);
      }
      if (expected !== null && buffer.length >= expected) finish(null, buffer.subarray(0, expected).toString('utf8'));
    });
  });
}

function adbHostDeviceCommand(serial, command, host = '127.0.0.1', port = 5037) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const frame = (value) => `${value.length.toString(16).padStart(4, '0')}${value}`;
    let phase = 'transport';
    let statusBuffer = Buffer.alloc(0);
    let output = [];
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setTimeout(10000, () => finish(new Error('ADB device command timeout')));
    socket.on('error', (error) => finish(error));
    socket.on('connect', () => socket.write(frame(`host:transport:${serial}`)));
    socket.on('data', (chunk) => {
      if (phase === 'transport' || phase === 'service') {
        statusBuffer = Buffer.concat([statusBuffer, chunk]);
        if (statusBuffer.length < 4) return;
        const status = statusBuffer.subarray(0, 4).toString('ascii');
        if (status !== 'OKAY') return finish(new Error(`ADB server rejected ${command}`));
        const remainder = statusBuffer.subarray(4);
        statusBuffer = Buffer.alloc(0);
        if (phase === 'transport') {
          phase = 'service';
          socket.write(frame(command));
          if (remainder.length) {
            statusBuffer = remainder;
            if (statusBuffer.length >= 4) {
              const next = statusBuffer.subarray(0, 4).toString('ascii');
              if (next !== 'OKAY') return finish(new Error(`ADB service failed: ${next}`));
              output.push(statusBuffer.subarray(4));
              statusBuffer = Buffer.alloc(0);
              phase = 'output';
            }
          }
          return;
        }
        output.push(remainder);
        phase = 'output';
      } else output.push(chunk);
    });
    socket.on('end', () => finish(null, Buffer.concat(output)));
    socket.on('close', () => { if (!settled) finish(null, Buffer.concat(output)); });
  });
}

class DeviceService {
  constructor(adbPath = findAdbPath()) {
    this.adbPath = adbPath;
    this.inputChannels = new Map();
    this.lastKeyRepeatAt = new Map();
  }

  getInputChannel(serial) {
    const existing = this.inputChannels.get(serial);
    if (existing && !existing.failed && !existing.child.killed && !existing.child.stdin.destroyed) return existing;
    const child = spawn(this.adbPath, ['-s', serial, 'shell'], {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    const channel = { child, queue: Promise.resolve(), failed: false, pendingReject: null, pendingWrites: 0 };
    this.inputChannels.set(serial, channel);
    const clear = () => {
      if (this.inputChannels.get(serial) === channel) this.inputChannels.delete(serial);
    };
    const markFailed = (error) => {
      channel.failed = true;
      channel.error = error instanceof Error ? error : new Error('ADB input channel closed');
      channel.pendingReject?.(channel.error);
      channel.pendingReject = null;
      clear();
    };
    child.once('error', markFailed);
    child.once('close', () => {
      channel.failed = true;
      channel.pendingReject?.(channel.error || new Error('ADB input channel closed'));
      channel.pendingReject = null;
      clear();
    });
    child.stdin?.on('error', markFailed);
    child.stderr?.resume();
    return channel;
  }

  closeInputChannels() {
    for (const channel of this.inputChannels.values()) {
      channel.child.stdin?.end();
      channel.child.kill();
    }
    this.inputChannels.clear();
  }

  async writeInputCommand(serial, args) {
    const channel = this.getInputChannel(serial);
    channel.pendingWrites += 1;
    channel.queue = channel.queue.catch(() => {}).then(() => new Promise((resolve, reject) => {
      if (channel.failed || channel.child.stdin.destroyed || !channel.child.stdin.writable) return reject(channel.error || new Error('ADB input channel is closed'));
      const finish = (error) => {
        if (channel.pendingReject !== finish) return;
        channel.pendingReject = null;
        if (error) {
          channel.failed = true;
          channel.error = error;
          if (this.inputChannels.get(serial) === channel) this.inputChannels.delete(serial);
          reject(error);
        } else resolve();
      };
      channel.pendingReject = finish;
      try {
        channel.child.stdin.write(`${args.join(' ')}\n`, finish);
      } catch (error) {
        finish(error);
      }
    })).finally(() => { channel.pendingWrites = Math.max(0, channel.pendingWrites - 1); });
    await channel.queue;
    return true;
  }

  async ensureServer() {
    await run(this.adbPath, ['start-server']);
  }

  async listDevices() {
    try {
      await this.ensureServer();
      const result = await run(this.adbPath, ['devices', '-l']);
      return parseDevices(result.text);
    } catch (error) {
      // The ADB daemon may be available even when this process cannot spawn adb.exe.
      const result = await adbHostCommand('host:devices-l');
      return parseDevices(`List of devices attached\n${result}`);
    }
  }

  async connectWifi(address) {
    const normalized = normalizeWifiAddress(address);
    let result;
    try {
      result = await run(this.adbPath, ['connect', normalized]);
    } catch (error) {
      throw new Error(error.message || `Unable to connect to ${normalized}`);
    }
    const message = commandMessage(result);
    if (/failed|unable|no route|refused|timed out|cannot/i.test(message)) {
      throw new Error(message || `Unable to connect to ${normalized}`);
    }
    return { address: normalized, message: message || `connected to ${normalized}` };
  }

  async getDeviceIp(serial) {
    const read = async (command) => { try { return (await this.shell(serial, command)).text; } catch { return ''; } };
    const wlan = await read(['ip', 'addr', 'show', 'wlan0']);
    const dhcp = await read(['getprop', 'dhcp.wlan0.ipaddress']);
    const wlan1 = await read(['getprop', 'dhcp.wlan1.ipaddress']);
    const routes = await read(['ip', 'route']);
    const ip = extractIp(wlan) || extractIp(dhcp) || extractIp(wlan1) || extractIp(routes);
    if (!ip) throw new Error('Unable to determine the phone Wi-Fi IP. Connect the phone to the same network first.');
    return ip;
  }

  async getScreenSize(serial) {
    const result = await this.shell(serial, ['wm', 'size']);
    const size = parseScreenSize(result.text);
    if (!size) throw new Error(`Unable to read screen size for ${serial}`);
    return { ...size, maxSize: Math.max(size.width, size.height) };
  }

  async enableWifi(serial, port = 5555) {
    const targetPort = Number.parseInt(port, 10);
    if (!Number.isInteger(targetPort) || targetPort < 1024 || targetPort > 65535) throw new Error('TCP/IP port must be between 1024 and 65535');
    const device = (await this.listDevices()).find((item) => item.serial === serial);
    if (!device) throw new Error(`Device ${serial} is not connected over USB`);
    if (device.transport === 'wifi') return { address: normalizeWifiAddress(serial, targetPort), ip: serial.split(':')[0], port: targetPort, message: 'Already connected over Wi-Fi' };
    const result = await run(this.adbPath, ['-s', serial, 'tcpip', String(targetPort)]);
    const message = commandMessage(result);
    if (/error|failed|unable/i.test(message)) throw new Error(message);
    const ip = await this.getDeviceIp(serial);
    const connected = await this.connectWifi(`${ip}:${targetPort}`);
    return { ...connected, ip, port: targetPort, message: connected.message || message };
  }

  async pairWifi(pairingAddress, pairingCode, connectAddress = '') {
    const normalizedPairing = normalizeWifiAddress(pairingAddress, 37099);
    const code = String(pairingCode || '').trim();
    if (!code) throw new Error('Pairing code is required');
    let result;
    try { result = await run(this.adbPath, ['pair', normalizedPairing, code]); }
    catch (error) { throw new Error(error.message || `Unable to pair with ${normalizedPairing}`); }
    const pairMessage = commandMessage(result);
    if (/failed|unable|error/i.test(pairMessage)) throw new Error(pairMessage);
    let connected = null;
    const requestedConnection = String(connectAddress || '').trim();
    if (requestedConnection) connected = await this.connectWifi(requestedConnection);
    else {
      for (let attempt = 0; attempt < 4 && !connected; attempt += 1) {
        try {
          const services = await run(this.adbPath, ['mdns', 'services']);
          const address = parseMdnsConnectAddress(services.text);
          if (address) connected = await this.connectWifi(address);
        } catch { /* mDNS can be unavailable or slow to publish the service */ }
        if (!connected && attempt < 3) await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    return { pairingAddress: normalizedPairing, message: pairMessage, paired: true, connected, services: connected ? [connected.address] : [] };
  }

  async shell(serial, args) {
    try { return await run(this.adbPath, ['-s', serial, 'shell', ...args]); }
    catch {
      const output = await adbHostDeviceCommand(serial, `shell:${args.join(' ')}`);
      return { output, text: output.toString('utf8'), error: '' };
    }
  }

  async touch(serial, action, x, y) {
    const normalizedAction = String(action || '').toUpperCase();
    if (!['DOWN', 'MOVE', 'UP', 'CANCEL'].includes(normalizedAction)) {
      throw new Error(`Unsupported touch action: ${action}`);
    }
    await this.writeInputCommand(serial, ['input', 'motionevent', normalizedAction, String(Math.round(x)), String(Math.round(y))]);
    return true;
  }

  async keyEvent(serial, keycode, metaState = 0, repeat = 0) {
    const code = Number(keycode);
    const meta = Number(metaState);
    if (!Number.isInteger(code) || code < 0 || !Number.isInteger(meta) || meta < 0) {
      throw new Error('Invalid key event');
    }
    const modifiers = [];
    if (meta & 0x41) modifiers.push('KEYCODE_SHIFT_LEFT');
    if (meta & 0x12) modifiers.push('KEYCODE_ALT_LEFT');
    if (meta & 0x3000) modifiers.push('KEYCODE_CTRL_LEFT');
    if (meta & 0x30000) modifiers.push('KEYCODE_META_LEFT');
    const key = INPUT_KEY_NAMES.get(code) || String(code);
    const args = modifiers.length
      ? ['input', 'keycombination', ...modifiers, key]
      : ['input', 'keyevent', String(code)];
    const channel = this.getInputChannel(serial);
    if (Number(repeat) > 0) {
      const now = Date.now();
      const lastAt = this.lastKeyRepeatAt.get(serial) || 0;
      if (now - lastAt < 35 || channel.pendingWrites >= 8) return true;
      this.lastKeyRepeatAt.set(serial, now);
    }
    await this.writeInputCommand(serial, args);
    return true;
  }

  async typeText(serial, text) {
    const escaped = String(text ?? '').replace(/%/g, '\\%').replace(/ /g, '%s');
    await this.shell(serial, ['input', 'text', escaped]);
    return true;
  }

  async setResolution(serial, width, height) {
    const w = Number.parseInt(width, 10);
    const h = Number.parseInt(height, 10);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 240 || h < 240 || w > 7680 || h > 7680) {
      throw new Error('Resolution must be between 240 and 7680 pixels');
    }
    // This setting belongs to the video encoder only. Never call `wm size`,
    // which changes the phone's system display configuration.
    return { width: w, height: h, maxSize: Math.max(w, h) };
  }
}

module.exports = { DeviceService, parseDevices, parseScreenSize, normalizeWifiAddress, extractIp, parseMdnsConnectAddress, run, adbHostCommand, adbHostDeviceCommand };
