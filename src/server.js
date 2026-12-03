const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { DeviceService } = require('./device-service');
const { VideoStreamManager } = require('./video-stream');

const service = new DeviceService();
const streams = new VideoStreamManager(service.adbPath);
const root = path.join(__dirname, '..', 'dist');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2' };

function json(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function body(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (error) { reject(error); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, 'http://localhost');
  try {
    if (parsed.pathname === '/api/devices' && req.method === 'GET') return json(res, 200, await service.listDevices());
    if (parsed.pathname === '/api/screen-size' && req.method === 'GET') {
      const serial = parsed.searchParams.get('serial');
      if (!serial) return json(res, 400, { error: 'Device serial is required' });
      return json(res, 200, await service.getScreenSize(serial));
    }
    if (parsed.pathname === '/api/connect' && req.method === 'POST') return json(res, 200, await service.connectWifi((await body(req)).address));
    if (parsed.pathname === '/api/enable-wifi' && req.method === 'POST') { const data = await body(req); return json(res, 200, await service.enableWifi(data.serial, data.port)); }
    if (parsed.pathname === '/api/pair' && req.method === 'POST') { const data = await body(req); return json(res, 200, await service.pairWifi(data.pairingAddress, data.pairingCode, data.connectAddress)); }
    if (parsed.pathname === '/api/touch' && req.method === 'POST') {
      const data = await body(req);
      if (Array.isArray(data.targets) && data.targets.length) {
        const sourceWidth = Number(data.sourceWidth) || 1;
        const sourceHeight = Number(data.sourceHeight) || 1;
        const targets = [...new Set(data.targets.filter((serial) => typeof serial === 'string' && serial))];
        const results = await Promise.allSettled(targets.map(async (serial) => {
          const session = streams.sessions.get(serial);
          const size = session?.meta?.width && session?.meta?.height
            ? { width: session.meta.width, height: session.meta.height }
            : await service.getScreenSize(serial);
          const x = Math.round(Number(data.x) / sourceWidth * size.width);
          const y = Math.round(Number(data.y) / sourceHeight * size.height);
          if (session && !session.closed) return streams.touch(serial, data.action, x, y);
          return service.touch(serial, data.action, x, y);
        }));
        const failures = results.filter((result) => result.status === 'rejected');
        if (failures.length === results.length) throw failures[0].reason;
        return json(res, 200, { ok: true, failedDevices: failures.length });
      }
      if (streams.sessions.has(data.serial)) return json(res, 200, { ok: streams.touch(data.serial, data.action, data.x, data.y) });
      return json(res, 200, { ok: await service.touch(data.serial, data.action, data.x, data.y) });
    }
    if (parsed.pathname === '/api/key' && req.method === 'POST') {
      const data = await body(req);
      if (streams.sessions.has(data.serial)) {
        return json(res, 200, { ok: await streams.sendKeyStroke(data.serial, data.keycode, data.metaState, data.repeat || 0) });
      }
      return json(res, 200, { ok: await service.keyEvent(data.serial, data.keycode, data.metaState, data.repeat || 0) });
    }
    if (parsed.pathname === '/api/text' && req.method === 'POST') {
      const data = await body(req);
      const result = data.transport === 'adb'
        ? await service.typeText(data.serial, data.text)
        : streams.sessions.has(data.serial)
        ? await streams.sendText(data.serial, data.text)
        : await service.typeText(data.serial, data.text);
      return json(res, 200, { ok: result });
    }
    if (parsed.pathname === '/api/clipboard/set' && req.method === 'POST') {
      const data = await body(req);
      const result = streams.sessions.has(data.serial)
        ? await streams.setClipboard(data.serial, data.text, data.paste !== false)
        : data.paste !== false && await service.typeText(data.serial, data.text);
      return json(res, 200, { ok: result !== false });
    }
    if (parsed.pathname === '/api/clipboard/get' && req.method === 'POST') {
      const data = await body(req);
      return json(res, 200, { text: await streams.requestClipboard(data.serial, data.copyKey) });
    }
    if (parsed.pathname === '/api/resolution' && req.method === 'POST') { const data = await body(req); return json(res, 200, await service.setResolution(data.serial, data.width, data.height)); }
    const requestedPath = parsed.pathname === '/' ? 'index.html' : decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
    const file = path.resolve(root, requestedPath);
    if (!file.startsWith(`${root}${path.sep}`) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (error) { json(res, 500, { error: error.message }); }
});

function wsFrame(payload, opcode = 2) {
  const length = payload.length;
  if (length < 126) return Buffer.concat([Buffer.from([0x80 | opcode, length]), payload]);
  if (length < 65536) { const header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(length, 2); return Buffer.concat([header, payload]); }
  const header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(length), 2); return Buffer.concat([header, payload]);
}

class WebSocketClient {
  constructor(socket) {
    this.socket = socket;
    this.closing = false;
    this.receiveBuffer = Buffer.alloc(0);
    this.socket.setNoDelay(true);
    this.socket.on('error', () => { this.closing = true; });
    this.socket.on('data', (chunk) => this.receive(chunk));
  }
  receive(chunk) {
    this.receiveBuffer = Buffer.concat([this.receiveBuffer, chunk]);
    while (this.receiveBuffer.length >= 2) {
      const first = this.receiveBuffer[0];
      const second = this.receiveBuffer[1];
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.receiveBuffer.length < 4) return;
        length = this.receiveBuffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.receiveBuffer.length < 10) return;
        const longLength = this.receiveBuffer.readBigUInt64BE(2);
        if (longLength > BigInt(Number.MAX_SAFE_INTEGER)) return this.close();
        length = Number(longLength);
        offset = 10;
      }
      const masked = (second & 0x80) !== 0;
      if (!masked || this.receiveBuffer.length < offset + 4 + length) return;
      const mask = this.receiveBuffer.subarray(offset, offset + 4);
      offset += 4;
      const payload = Buffer.allocUnsafe(length);
      for (let index = 0; index < length; index += 1) payload[index] = this.receiveBuffer[offset + index] ^ mask[index % 4];
      this.receiveBuffer = this.receiveBuffer.subarray(offset + length);
      const opcode = first & 0x0f;
      if (opcode === 8) return this.close(payload);
      if (opcode === 9) this.send(wsFrame(payload, 10));
    }
  }
  send(payload) {
    if (this.closing || this.socket.destroyed || !this.socket.writable || this.socket.writableEnded) return false;
    // Keep a live preview close to real time. A queued megabyte is already
    // hundreds of milliseconds of old video at the default bitrate.
    if (this.socket.writableLength > 256 * 1024) {
      this.closing = true;
      this.socket.destroy();
      return false;
    }
    try { return this.socket.write(payload); }
    catch { this.close(); return false; }
  }
  sendText(value) { return this.send(wsFrame(Buffer.from(JSON.stringify(value)), 1)); }
  sendBinary(timestamp, keyframe, packet) { const payload = Buffer.allocUnsafe(9 + packet.length); payload.writeBigUInt64BE(BigInt(timestamp), 0); payload[8] = keyframe ? 1 : 0; packet.copy(payload, 9); return this.send(wsFrame(payload)); }
  close(payload = Buffer.alloc(0)) {
    if (this.closing || this.socket.destroyed || this.socket.writableEnded) return;
    this.closing = true;
    if (!this.socket.writable) { this.socket.destroy(); return; }
    try { this.socket.end(wsFrame(payload, 8), () => {}); } catch { this.socket.destroy(); }
  }
}

server.on('upgrade', async (req, socket) => {
  const parsed = new URL(req.url, 'http://localhost');
  if (parsed.pathname !== '/stream' || !req.headers['sec-websocket-key']) { socket.destroy(); return; }
  const serial = parsed.searchParams.get('serial');
  const fps = Math.max(5, Math.min(60, Number.parseInt(parsed.searchParams.get('fps') || '30', 10)));
  const requestedBitRate = Number.parseInt(parsed.searchParams.get('bitrate') || '24000000', 10);
  const bitRate = [8000000, 16000000, 24000000].includes(requestedBitRate) ? requestedBitRate : 24000000;
  const requestedMaxSize = Number.parseInt(parsed.searchParams.get('maxsize') || '', 10);
  const maxSize = Number.isFinite(requestedMaxSize) && requestedMaxSize >= 240 && requestedMaxSize <= 7680 ? requestedMaxSize : null;
  if (!serial) { socket.destroy(); return; }
  const accept = require('node:crypto').createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const client = new WebSocketClient(socket);
  let session;
  let socketClosed = false;
  socket.on('close', () => {
    socketClosed = true;
    session?.removeClient(client);
  });
  try {
    session = await streams.get(serial, fps, bitRate, maxSize);
    if (socketClosed || socket.destroyed) { session.removeClient(client); return; }
    session.addClient(client);
    socket.on('error', () => session.removeClient(client));
  } catch (error) {
    client.sendText({ type: 'error', message: error.message });
    client.close();
  }
});

const configuredPort = Number(process.env.PORT || 3210);
let port = configuredPort;
let resolveServerReady;
let rejectServerReady;
const serverReady = new Promise((resolve, reject) => {
  resolveServerReady = resolve;
  rejectServerReady = reject;
});

function listenServer(candidatePort) {
  const onListening = () => {
    server.removeListener('error', onError);
    port = server.address().port;
    console.log(`ScreenDock web mode: http://127.0.0.1:${port}`);
    resolveServerReady(port);
  };
  const onError = (error) => {
    server.removeListener('listening', onListening);
    if (error.code === 'EADDRINUSE' && candidatePort === configuredPort) {
      listenServer(0);
      return;
    }
    rejectServerReady(error);
  };
  server.once('listening', onListening);
  server.once('error', onError);
  server.listen(candidatePort, '127.0.0.1');
}

listenServer(configuredPort);

module.exports = { server, port, streams, serverReady };
