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
    this.serverProcess = null;
    this.buffer = Buffer.alloc(0);
    this.meta = null;
    this.codecId = null;
    this.sessionMetaReceived = false;
    this.codecConfig = null;
    this.codecString = 'avc1.640034';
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
      if (!this.closed) this.fail(new Error(this.serverOutput.trim() || `scrcpy-server exited with code ${code}`));
    });
    const videoConnection = await this.connectWithRetry();
    this.socket = videoConnection.socket;
    this.socket.setNoDelay(true);
    this.socket.on('data', (chunk) => this.consume(chunk));
    if (videoConnection.initialData?.length) this.consume(videoConnection.initialData);
    this.socket.on('error', (error) => this.fail(error));
    this.socket.on('close', () => { if (!this.closed) this.fail(new Error('Video stream closed')); });
    this.controlSocket = await this.connectControlWithRetry();
    this.controlSocket.setNoDelay(true);
    this.controlSocket.on('data', () => {});
    this.controlSocket.on('error', (error) => this.fail(error));
    this.controlSocket.on('close', () => { if (!this.closed) this.fail(new Error('scrcpy control channel closed')); });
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

  fail(error) { this.broadcastText({ type: 'error', message: error.message }); this.stop(); }
  stop() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idleTimer);
    this.socket?.destroy();
    this.controlSocket?.destroy();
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
    existing?.stop();
    const session = new VideoSession(serial, fps, bitRate, maxSize, this.adbPath);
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
}

module.exports = { VideoStreamManager, VideoSession, encodeTouchMessage };
