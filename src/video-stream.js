const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { DeviceService, run } = require('./device-service');

const SERVER_PATH = process.env.SCRCPY_SERVER_PATH || [
  ...(process.resourcesPath ? [path.join(process.resourcesPath, 'vendor', 'scrcpy-server')] : []),
  path.join(__dirname, '..', 'vendor', 'scrcpy-server'),
].find((candidate) => require('node:fs').existsSync(candidate));
const SERVER_VERSION = '4.1';
const SOCKET_CONNECT_TIMEOUT_MS = 500;
const SOCKET_CONNECT_ATTEMPTS = 20;
const SOCKET_RETRY_DELAY_MS = 100;
const SOCKET_CONNECT_TOTAL_TIMEOUT_MS = SOCKET_CONNECT_ATTEMPTS * SOCKET_CONNECT_TIMEOUT_MS + (SOCKET_CONNECT_ATTEMPTS - 1) * SOCKET_RETRY_DELAY_MS;
const STREAM_IDLE_GRACE_MS = 1500;
const CONTROL_READY_WAIT_MS = 30000;

function encodeTouchMessage(action, x, y, width, height) {
  const actions = { DOWN: 0, UP: 1, MOVE: 2, CANCEL: 3 };
  const normalizedAction = String(action || '').toUpperCase();
  if (!(normalizedAction in actions)) throw new Error(`Unsupported touch action: ${action}`);
  if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1 || width > 65535 || height > 65535) {
    throw new Error('Invalid touch position or screen size');
  }
  const message = Buffer.alloc(32);
  message[0] = 2;
  message[1] = actions[normalizedAction];
  message.writeBigUInt64BE(0n, 2);
  message.writeInt32BE(Math.max(0, Math.min(width - 1, Math.round(x))), 10);
  message.writeInt32BE(Math.max(0, Math.min(height - 1, Math.round(y))), 14);
  message.writeUInt16BE(width, 18);
  message.writeUInt16BE(height, 20);
  message.writeUInt16BE(normalizedAction === 'UP' || normalizedAction === 'CANCEL' ? 0 : 65535, 22);
  message.writeUInt32BE(0, 24);
  message.writeUInt32BE(0, 28);
  return message;
}

function encodeKeyMessage(action, keycode, repeat = 0, metaState = 0) {
  const actions = { DOWN: 0, UP: 1 };
  const normalizedAction = String(action || '').toUpperCase();
  if (!(normalizedAction in actions)) throw new Error(`Unsupported key action: ${action}`);
  if (![keycode, repeat, metaState].every(Number.isInteger) || keycode < 0 || repeat < 0 || metaState < 0) throw new Error('Invalid key event');
  const message = Buffer.alloc(14);
  message[0] = 0;
  message[1] = actions[normalizedAction];
  message.writeInt32BE(keycode, 2);
  message.writeInt32BE(repeat, 6);
  message.writeInt32BE(metaState, 10);
  return message;
}

class VideoSession {
  constructor(serial, fps, bitRate, maxSize, adbPath) {
    this.serial = serial;
    this.fps = fps;
    this.bitRate = bitRate;
    this.maxSize = maxSize;
    this.adbPath = adbPath;
    this.port = null;
    this.socket = null;
    this.controlSocket = null;
    this.controlBuffer = Buffer.alloc(0);
    this.clipboardRequests = [];
    this.clipboardSequence = 0n;
    this.serverProcess = null;
    this.buffer = Buffer.alloc(0);
    this.meta = null;
    this.codecId = null;
    this.sessionMetaReceived = false;
    this.codecConfig = null;
    this.codecString = 'avc1.640034';
    this.videoPackets = 0;
    this.lastVideoPacketAt = 0;
    this.onDiagnostic = null;
    this.clients = new Set();
    this.closed = false;
    this.idleTimer = null;
    this.serverOutput = '';
  }

  async start() {
    await run(this.adbPath, ['-s', this.serial, 'push', SERVER_PATH, '/data/local/tmp/screendock-server.jar']);
    this.scid = crypto.randomInt(0, 0x80000000).toString(16).padStart(8, '0');
    this.socketName = `scrcpy_${this.scid}`;
    const forward = await run(this.adbPath, ['-s', this.serial, 'forward', 'tcp:0', `localabstract:${this.socketName}`]);
    this.port = Number.parseInt(forward.text.trim(), 10);
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) {
      throw new Error(`ADB returned an invalid scrcpy forward port: ${forward.text.trim()}`);
    }
    const maxSizeArg = this.maxSize ? ` max_size=${this.maxSize}` : '';
    this.serverProcess = require('node:child_process').spawn(this.adbPath, [
      '-s', this.serial, 'shell',
      `CLASSPATH=/data/local/tmp/screendock-server.jar app_process / com.genymobile.scrcpy.Server ${SERVER_VERSION} scid=${this.scid} tunnel_forward=true audio=false control=true send_dummy_byte=true send_device_meta=true send_frame_meta=true power_on=true stay_awake=true max_fps=${this.fps} video_codec=h264 video_bit_rate=${this.bitRate}${maxSizeArg}`,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.serverProcess.on('error', (error) => this.fail(error));
    for (const output of [this.serverProcess.stdout, this.serverProcess.stderr]) {
      output?.on('data', (chunk) => {
        const text = chunk.toString();
        this.serverOutput = `${this.serverOutput}${text}`.slice(-4000);
        if (/ERROR|FATAL/i.test(text)) this.fail(new Error(text.trim()));
      });
    }
    this.serverProcess.on('close', (code) => {
      this.onDiagnostic?.({
        stage: 'scrcpy-process-close',
        serial: this.serial,
        code,
        signal: this.serverProcess?.signalCode || null,
        sessionAlreadyClosed: this.closed,
        serverOutput: this.serverOutput,
      });
      if (!this.closed) this.fail(new Error(this.serverOutput.trim() || `scrcpy-server exited with code ${code}`));
    });
    const videoConnection = await this.connectWithRetry();
    this.socket = videoConnection.socket;
    this.socket.setNoDelay(true);
    this.socket.on('data', (chunk) => this.consume(chunk));
    if (videoConnection.initialData?.length) this.consume(videoConnection.initialData);
    this.socket.on('error', (error) => {
      this.onDiagnostic?.({ stage: 'video-socket-error', serial: this.serial, error: error.message });
      this.fail(error);
    });
    this.socket.on('end', () => this.onDiagnostic?.({ stage: 'video-socket-end', serial: this.serial, bytesRead: this.socket.bytesRead }));
    this.socket.on('close', (hadError) => {
      this.onDiagnostic?.({ stage: 'video-socket-close', serial: this.serial, hadError, bytesRead: this.socket.bytesRead });
      if (!this.closed) this.fail(new Error('Video stream closed'));
    });
    this.controlSocket = await this.connectControlWithRetry();
    this.controlSocket.setNoDelay(true);
    this.controlSocket.on('data', (chunk) => this.consumeControl(chunk));
    this.controlSocket.on('error', (error) => {
      this.onDiagnostic?.({ stage: 'control-socket-error', serial: this.serial, error: error.message });
      this.failControl(error);
    });
    this.controlSocket.on('end', () => this.onDiagnostic?.({ stage: 'control-socket-end', serial: this.serial, bytesRead: this.controlSocket.bytesRead }));
    this.controlSocket.on('close', (hadError) => {
      this.onDiagnostic?.({ stage: 'control-socket-close', serial: this.serial, hadError, bytesRead: this.controlSocket?.bytesRead ?? null });
      if (!this.closed) this.failControl(new Error('scrcpy control channel closed'));
    });
    return this;
  }

  connectScrcpySocket(channel, expectDummyByte = false) {
    return new Promise((resolve, reject) => {
      let attempts = 0;
      const connect = () => {
        if (this.closed) return reject(new Error('Video stream was stopped'));
        attempts += 1;
        const socket = net.createConnection({ host: '127.0.0.1', port: this.port });
        let settled = false;
        let received = Buffer.alloc(0);
        const retry = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(retryTimer);
          socket.destroy();
          if (attempts >= SOCKET_CONNECT_ATTEMPTS) return reject(new Error(`Unable to connect to scrcpy ${channel} socket after ${Math.ceil(SOCKET_CONNECT_TOTAL_TIMEOUT_MS / 1000)}s: ${error?.message || 'connection timed out'}`));
          setTimeout(connect, SOCKET_RETRY_DELAY_MS);
        };
        const retryTimer = setTimeout(() => retry(new Error('connection timed out')), SOCKET_CONNECT_TIMEOUT_MS);
        socket.once('connect', () => {
          if (!expectDummyByte) {
            settled = true;
            clearTimeout(retryTimer);
            resolve({ socket });
          }
        });
        if (expectDummyByte) socket.on('data', (chunk) => {
          if (settled) return;
          received = Buffer.concat([received, chunk]);
          if (!received.length) return;
          if (received[0] !== 0) return retry(new Error('invalid scrcpy connection byte'));
          settled = true;
          clearTimeout(retryTimer);
          socket.removeAllListeners('data');
          resolve({ socket, initialData: received.subarray(1) });
        });
        socket.once('error', (error) => {
          if (settled) return;
          retry(error);
        });
        socket.once('close', () => {
          if (settled) return;
          retry(new Error('connection closed'));
        });
      };
      connect();
    });
  }

  connectControlWithRetry() {
    return this.connectScrcpySocket('control').then(({ socket }) => socket);
  }

  sendTouch(action, x, y) {
    if (this.closed || !this.controlSocket || !this.meta?.width || !this.meta?.height) {
      throw new Error('scrcpy control channel is unavailable');
    }
    const packet = encodeTouchMessage(action, x, y, this.meta.width, this.meta.height);
    if (this.controlSocket.writableLength > 64 * 1024 && String(action).toUpperCase() === 'MOVE') return false;
    return this.controlSocket.write(packet);
  }

  consumeControl(chunk) {
    this.controlBuffer = Buffer.concat([this.controlBuffer, chunk]);
    while (this.controlBuffer.length) {
      const type = this.controlBuffer[0];
      if (type === 0) {
        if (this.controlBuffer.length < 5) return;
        const length = this.controlBuffer.readUInt32BE(1);
        if (length > 16 * 1024 * 1024) {
          this.onDiagnostic?.({ stage: 'clipboard-response-invalid', serial: this.serial, length, bufferedBytes: this.controlBuffer.length, hex: this.controlBuffer.subarray(0, 32).toString('hex') });
          return this.failControl(new Error('Invalid clipboard response size'));
        }
        if (this.controlBuffer.length < 5 + length) return;
        const text = this.controlBuffer.subarray(5, 5 + length).toString('utf8');
        this.controlBuffer = this.controlBuffer.subarray(5 + length);
        const request = this.clipboardRequests.shift();
        request?.resolve(text);
        this.onClipboard?.(text);
        continue;
      }
      if (type === 1) {
        if (this.controlBuffer.length < 9) return;
        this.controlBuffer = this.controlBuffer.subarray(9);
        continue;
      }
      this.onDiagnostic?.({ stage: 'control-message-unsupported', serial: this.serial, type, bufferedBytes: this.controlBuffer.length });
      return this.failControl(new Error(`Unsupported scrcpy control response: ${type}`));
    }
  }

  sendKeyStroke(keycode, metaState = 0, repeat = 0) {
    if (this.closed || !this.controlSocket?.writable) throw new Error('scrcpy control channel is unavailable');
    const code = Number(keycode);
    const meta = Number(metaState);
    const repeatCount = Number(repeat);
    if (![code, meta, repeatCount].every(Number.isInteger) || code < 0 || meta < 0 || repeatCount < 0) {
      throw new Error('Invalid key event');
    }
    // Android receives the modifier state on the target key event. Sending
    // synthetic Ctrl/Shift key events as well can leave modifiers stuck when
    // shortcuts are repeated quickly, so keep each stroke to a down/up pair.
    return this.controlSocket.write(Buffer.concat([
      encodeKeyMessage('DOWN', code, repeatCount, meta),
      encodeKeyMessage('UP', code, 0, meta),
    ]));
  }

  sendText(text) {
    if (this.closed || !this.controlSocket?.writable) throw new Error('scrcpy control channel is unavailable');
    const data = Buffer.from(String(text ?? ''), 'utf8');
    if (data.length > 16 * 1024 * 1024) throw new Error('Text input is too long');
    const message = Buffer.alloc(5 + data.length);
    message[0] = 1;
    message.writeUInt32BE(data.length, 1);
    data.copy(message, 5);
    return this.controlSocket.write(message);
  }

  setClipboard(text, paste = true) {
    if (this.closed || !this.controlSocket?.writable) throw new Error('scrcpy control channel is unavailable');
    const data = Buffer.from(String(text ?? ''), 'utf8');
    if (data.length > 16 * 1024 * 1024) throw new Error('Clipboard text is too long');
    const sequence = ++this.clipboardSequence;
    const message = Buffer.alloc(14 + data.length);
    message[0] = 9;
    message.writeBigUInt64BE(sequence, 1);
    message[9] = paste ? 1 : 0;
    message.writeUInt32BE(data.length, 10);
    data.copy(message, 14);
    return this.controlSocket.write(message);
  }

  requestClipboard(copyKey = 1) {
    if (this.closed || !this.controlSocket?.writable) return Promise.reject(new Error('scrcpy control channel is unavailable'));
    if (![0, 1, 2].includes(Number(copyKey))) return Promise.reject(new Error('Invalid clipboard copy mode'));
    return new Promise((resolve, reject) => {
      const request = { resolve: null, reject: null };
      const timer = setTimeout(() => {
        const index = this.clipboardRequests.indexOf(request);
        if (index >= 0) this.clipboardRequests.splice(index, 1);
        reject(new Error('Timed out reading phone clipboard'));
      }, 3000);
      request.resolve = (text) => { clearTimeout(timer); resolve(text); };
      request.reject = (error) => { clearTimeout(timer); reject(error); };
      this.clipboardRequests.push(request);
      try {
        this.controlSocket.write(Buffer.from([8, Number(copyKey)]));
      } catch (error) {
        this.clipboardRequests.splice(this.clipboardRequests.indexOf(request), 1);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  connectWithRetry() {
    return this.connectScrcpySocket('video', true);
  }

  consume(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (!this.meta && this.buffer.length >= 64) {
      this.meta = { name: this.buffer.subarray(0, 64).toString('utf8').replace(/\0.*$/, ''), width: 0, height: 0 };
      this.buffer = this.buffer.subarray(64);
    }
    if (this.meta && this.codecId === null && this.buffer.length >= 4) {
      this.codecId = this.buffer.readUInt32BE(0);
      this.buffer = this.buffer.subarray(4);
      if (this.codecId !== 0x68323634) return this.fail(new Error(`Unsupported video codec: 0x${this.codecId.toString(16)}`));
    }
    if (this.codecId !== null && !this.sessionMetaReceived && this.buffer.length >= 12) {
      if ((this.buffer[0] & 0x80) === 0) return this.fail(new Error('Missing scrcpy video session header'));
      this.meta.width = this.buffer.readUInt32BE(4);
      this.meta.height = this.buffer.readUInt32BE(8);
      this.buffer = this.buffer.subarray(12);
      this.sessionMetaReceived = true;
      this.broadcastText({ type: 'configuration', ...this.meta, codec: this.codecString });
    }
    while (this.sessionMetaReceived && this.buffer.length >= 12) {
      if ((this.buffer[0] & 0x80) !== 0) {
        this.meta.width = this.buffer.readUInt32BE(4);
        this.meta.height = this.buffer.readUInt32BE(8);
        this.buffer = this.buffer.subarray(12);
        this.broadcastText({ type: 'configuration', ...this.meta, codec: this.codecString });
        continue;
      }
      const ptsRaw = this.buffer.readBigUInt64BE(0);
      const length = this.buffer.readUInt32BE(8);
      if (length > 32 * 1024 * 1024) return this.fail(new Error('Invalid video packet size'));
      if (this.buffer.length < 12 + length) return;
      const packet = this.buffer.subarray(12, 12 + length);
      this.buffer = this.buffer.subarray(12 + length);
      this.videoPackets += 1;
      this.lastVideoPacketAt = Date.now();
      const keyFlag = 1n << 61n;
      const configFlag = 1n << 62n;
      const keyframe = (ptsRaw & keyFlag) !== 0n;
      const pts = ptsRaw & ((1n << 61n) - 1n);
      if ((ptsRaw & configFlag) !== 0n) {
        this.codecConfig = packet;
        const sps = packet.indexOf(Buffer.from([0, 0, 0, 1, 0x67]));
        if (sps >= 0 && packet.length >= sps + 8) this.codecString = `avc1.${packet.subarray(sps + 5, sps + 8).toString('hex')}`;
        this.broadcastText({ type: 'codec-config', data: packet.toString('base64'), codec: this.codecString });
      }
      else this.broadcastBinary(Number(pts), keyframe, packet);
    }
  }

  addClient(client) {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.clients.add(client);
    if (this.sessionMetaReceived) client.sendText({ type: 'configuration', ...this.meta, codec: this.codecString });
    if (this.codecConfig) client.sendText({ type: 'codec-config', data: this.codecConfig.toString('base64'), codec: this.codecString });
  }
  removeClient(client) {
    this.clients.delete(client);
    if (!this.clients.size && !this.closed) {
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        if (!this.clients.size && !this.closed) this.stop();
      }, STREAM_IDLE_GRACE_MS);
    }
  }
  broadcastText(value) { for (const client of this.clients) client.sendText(value); }
  broadcastBinary(timestamp, keyframe, packet) { for (const client of this.clients) client.sendBinary(timestamp, keyframe, packet); }

  fail(error) {
    this.onDiagnostic?.({ stage: 'video-session-fail', serial: this.serial, error: error.message, serverOutput: this.serverOutput });
    this.broadcastText({ type: 'error', message: error.message });
    this.stop(error.message);
  }
  failControl(error) {
    if (this.closed || !this.controlSocket) return;
    this.onDiagnostic?.({ stage: 'control-session-fail', serial: this.serial, error: error.message, bufferedBytes: this.controlBuffer.length });
    this.broadcastText({ type: 'control-error', message: error.message });
    const controlSocket = this.controlSocket;
    this.controlSocket = null;
    controlSocket.destroy();
    for (const request of this.clipboardRequests.splice(0)) request.reject(error);
  }
  stop(reason = 'Video stream stopped') {
    if (this.closed) return;
    this.onDiagnostic?.({ stage: 'video-session-stop', serial: this.serial, reason, videoPackets: this.videoPackets, serverOutput: this.serverOutput });
    this.closed = true;
    clearTimeout(this.idleTimer);
    this.broadcastText({ type: 'error', message: reason });
    this.socket?.destroy();
    this.controlSocket?.destroy();
    for (const client of this.clients) client.close();
    this.clients.clear();
    for (const request of this.clipboardRequests.splice(0)) request.reject(new Error('Video stream stopped'));
    this.serverProcess?.kill();
    if (this.port) {
      run(this.adbPath, ['-s', this.serial, 'forward', '--remove', `tcp:${this.port}`]).catch(() => {});
      this.port = null;
    }
    this.onStopped?.(this);
  }
}

class VideoStreamManager {
  constructor(adbPath) {
    this.adbPath = adbPath || new DeviceService().adbPath;
    this.sessions = new Map();
    this.pending = new Map();
  }
  async get(serial, fps = 30, bitRate = 24000000, maxSize = null) {
    const existing = this.sessions.get(serial);
    if (existing && existing.fps === fps && existing.bitRate === bitRate && existing.maxSize === maxSize && !existing.closed) return existing;
    const pending = this.pending.get(serial);
    if (pending) {
      if (pending.fps === fps && pending.bitRate === bitRate && pending.maxSize === maxSize) return pending.promise;
      await pending.promise.catch(() => {});
      return this.get(serial, fps, bitRate, maxSize);
    }
    existing?.stop('Video settings changed');
    const session = new VideoSession(serial, fps, bitRate, maxSize, this.adbPath);
    session.onClipboard = (text) => this.onClipboard?.(serial, text);
    session.onDiagnostic = (record) => this.onDiagnostic?.(record);
    session.onStopped = (stopped) => {
      if (this.sessions.get(serial) === stopped) this.sessions.delete(serial);
    };
    this.sessions.set(serial, session);
    const promise = session.start();
    this.pending.set(serial, { fps, bitRate, maxSize, promise });
    try { return await promise; } catch (error) { session.stop(); this.sessions.delete(serial); throw error; }
    finally { if (this.pending.get(serial)?.promise === promise) this.pending.delete(serial); }
  }
  stop(serial) { this.pending.delete(serial); this.sessions.get(serial)?.stop(); this.sessions.delete(serial); }
  stopAll() { this.pending.clear(); for (const session of this.sessions.values()) session.stop(); this.sessions.clear(); }
  touch(serial, action, x, y) {
    const session = this.sessions.get(serial);
    if (!session || session.closed) throw new Error('Start the device preview before sending touch input');
    return session.sendTouch(action, x, y);
  }
  async readySession(serial, message) {
    const deadline = Date.now() + CONTROL_READY_WAIT_MS;
    while (Date.now() < deadline) {
      const session = this.sessions.get(serial);
      if (session && !session.closed && session.controlSocket?.writable) return session;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(message);
  }
  async sendKeyStroke(serial, keycode, metaState = 0, repeat = 0) {
    const session = await this.readySession(serial, 'Start the device preview before sending keyboard input');
    return session.sendKeyStroke(keycode, metaState, repeat);
  }
  async sendText(serial, text) {
    const session = await this.readySession(serial, 'Start the device preview before sending text');
    return session.sendText(text);
  }
  async setClipboard(serial, text, paste = true) {
    const session = await this.readySession(serial, 'Start the device preview before using clipboard');
    return session.setClipboard(text, paste);
  }
  async requestClipboard(serial, copyKey = 1) {
    const session = await this.readySession(serial, 'Start the device preview before reading clipboard');
    return session.requestClipboard(copyKey);
  }
}

module.exports = { VideoStreamManager, VideoSession, encodeTouchMessage, encodeKeyMessage };
