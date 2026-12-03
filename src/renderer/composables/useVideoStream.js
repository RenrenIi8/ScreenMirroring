import { onBeforeUnmount, ref } from 'vue';
import { api } from '../services/api';

export function useVideoStream(configSource, options = {}) {
  const statusText = (key, fallback) => options.statusText?.(key) || fallback;
  const defaultStatus = statusText('click', '点击预览');
  const getConfig = typeof configSource === 'function' ? configSource : () => configSource || {};
  const touchEnabled = options.touch !== false;
  const active = ref(false);
  const status = ref(defaultStatus);
  let socket;
  let decoder;
  let meta;
  let codecConfig;
  let codec = 'avc1.640034';
  let waitingKeyframe = true;
  let canvas;
  let context;
  let generation = 0;
  let pendingFrame;
  let renderFrameId;
  let gesture;
  let detachTouch;
  let touchQueue = [];
  let sendingTouches = false;
  let activeSerial = '';
  let receivedPackets = 0;
  let decodedFrames = 0;
  let drawnFrames = 0;
  let lastPacketAt = 0;
  let lastDecodedAt = 0;
  let lastDrawnAt = 0;
  let reconnectAttempts = 0;
  let reconnectTimer;
  let stableTimer;
  let lastSocketError = '';

  const setStatus = (value) => {
    status.value = value;
  };

  const closeFrame = () => {
    pendingFrame?.close();
    pendingFrame = null;
    if (renderFrameId) cancelAnimationFrame(renderFrameId);
    renderFrameId = undefined;
  };

  const drawLatest = (frame) => {
    pendingFrame?.close();
    pendingFrame = frame;
    if (renderFrameId) return;
    renderFrameId = requestAnimationFrame(() => {
      renderFrameId = undefined;
      const next = pendingFrame;
      pendingFrame = null;
      if (next && context && canvas) {
        context.drawImage(next, 0, 0, canvas.width, canvas.height);
        drawnFrames += 1;
        lastDrawnAt = Date.now();
      }
      next?.close();
    });
  };

  const sendTouch = options.sendTouch || ((payload) => api.touch(payload));

  async function flushTouches() {
    if (sendingTouches) return;
    sendingTouches = true;
    try {
      while (touchQueue.length) {
        const payload = touchQueue.shift();
        try { await sendTouch(payload); } catch { /* reconnecting stream */ }
      }
    } finally {
      sendingTouches = false;
    }
  }

  function pointFromEvent(event) {
    const rect = canvas.getBoundingClientRect();
    const fit = getComputedStyle(canvas).objectFit;
    const scale = fit === 'cover'
      ? Math.max(rect.width / canvas.width, rect.height / canvas.height)
      : Math.min(rect.width / canvas.width, rect.height / canvas.height);
    const renderedWidth = canvas.width * scale;
    const renderedHeight = canvas.height * scale;
    const offsetX = (rect.width - renderedWidth) / 2;
    const offsetY = (rect.height - renderedHeight) / 2;
    return {
      x: Math.max(0, Math.min(canvas.width, (event.clientX - rect.left - offsetX) / scale)),
      y: Math.max(0, Math.min(canvas.height, (event.clientY - rect.top - offsetY) / scale)),
    };
  }

  function queueTouch(action, point) {
    if (!activeSerial) return;
    const payload = { serial: activeSerial, action, x: point.x, y: point.y, sourceWidth: canvas?.width, sourceHeight: canvas?.height };
    const last = touchQueue[touchQueue.length - 1];
    if (action === 'MOVE' && last?.action === 'MOVE') Object.assign(last, payload);
    else if ((action === 'UP' || action === 'CANCEL') && last?.action === 'MOVE') Object.assign(last, payload);
    else touchQueue.push(payload);
    void flushTouches();
  }

  function attachTouch() {
    const down = (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      const point = pointFromEvent(event);
      gesture = { pointerId: event.pointerId, lastX: point.x, lastY: point.y };
      canvas.setPointerCapture?.(event.pointerId);
      queueTouch('DOWN', point);
    };
    const move = (event) => {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      event.preventDefault();
      const events = event.getCoalescedEvents?.();
      const point = pointFromEvent(events?.length ? events[events.length - 1] : event);
      if (point.x === gesture.lastX && point.y === gesture.lastY) return;
      gesture.lastX = point.x;
      gesture.lastY = point.y;
      queueTouch('MOVE', point);
    };
    const up = (event, action = 'UP') => {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      event.preventDefault();
      queueTouch(action, pointFromEvent(event));
      gesture = undefined;
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    const cancel = (event) => up(event, 'CANCEL');
    canvas.addEventListener('pointercancel', cancel);
    return () => {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', cancel);
    };
  }

  function configureDecoder(codecName) {
    if (decoder || !meta || !codecConfig) return;
    codec = codecName;
    decoder = new VideoDecoder({
      output: (frame) => {
        decodedFrames += 1;
        lastDecodedAt = Date.now();
        drawLatest(frame);
      },
      error: (error) => setStatus(`${statusText('error', '视频解码错误')}: ${error.message}`),
    });
    decoder.configure({ codec, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true });
  }

  function stop() {
    generation += 1;
    active.value = false;
    clearTimeout(reconnectTimer);
    clearTimeout(stableTimer);
    reconnectAttempts = 0;
    socket?.close();
    decoder?.close();
    socket = undefined;
    decoder = undefined;
    meta = undefined;
    codecConfig = undefined;
    waitingKeyframe = true;
    closeFrame();
    detachTouch?.();
    detachTouch = undefined;
    touchQueue = [];
    activeSerial = '';
    receivedPackets = 0;
    decodedFrames = 0;
    drawnFrames = 0;
    lastPacketAt = 0;
    lastDecodedAt = 0;
    lastDrawnAt = 0;
    setStatus(defaultStatus);
    if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height);
  }

  async function start(targetCanvas) {
    if (active.value || !targetCanvas || !window.VideoDecoder) {
      if (!window.VideoDecoder) setStatus(statusText('unsupported', '当前环境不支持实时视频解码'));
      return;
    }
    canvas = targetCanvas;
    const { serial, fps = 30, bitRate = 24000000, maxSize = null } = getConfig();
    if (!serial) {
      setStatus(statusText('missing', '未指定设备'));
      return;
    }
    activeSerial = serial;
    context = canvas.getContext('2d', { alpha: false, desynchronized: true });
    active.value = true;
    const currentGeneration = ++generation;
    lastSocketError = '';
    setStatus(statusText('connecting', '正在连接视频流…'));
    const streamPort = await window.screenMirror?.getStreamPort?.() || 3210;
    if (currentGeneration !== generation || !active.value) return;
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    // The Electron hot-reload page is served by Vite on 5173. Its HTTP API
    // proxy works, but WebSocket upgrades are not reliable on all Vite/Electron
    // combinations, so connect the stream to the local stream server directly.
    const streamHost = location.port === '5173' ? `127.0.0.1:${streamPort}` : location.host;
    socket = new WebSocket(`${scheme}://${streamHost}/stream?serial=${encodeURIComponent(serial)}&fps=${fps}&bitrate=${bitRate}&maxsize=${encodeURIComponent(maxSize || '')}`);
    socket.binaryType = 'arraybuffer';
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') {
        const message = JSON.parse(event.data);
        if (message.type === 'configuration') {
          meta = message;
          canvas.width = message.width;
          canvas.height = message.height;
          configureDecoder(message.codec || codec);
        } else if (message.type === 'codec-config') {
          codecConfig = Uint8Array.from(atob(message.data), (char) => char.charCodeAt(0));
          configureDecoder(message.codec || meta?.codec || codec);
        } else if (message.type === 'error') {
          lastSocketError = message.message;
          setStatus(`${statusText('error', '视频流错误')}: ${message.message}`);
        }
        return;
      }
      if (!decoder) return;
      receivedPackets += 1;
      lastPacketAt = Date.now();
      if (!stableTimer) stableTimer = setTimeout(() => { reconnectAttempts = 0; stableTimer = undefined; }, 5000);
      const bytes = new Uint8Array(event.data);
      if (bytes.length < 10) return;
      const view = new DataView(event.data);
      const timestamp = Number(view.getBigUint64(0));
      const keyframe = bytes[8] === 1;
      if (waitingKeyframe && !keyframe) return;
      if (!waitingKeyframe && decoder.decodeQueueSize > 2) {
        waitingKeyframe = true;
        decoder.reset();
        decoder.configure({ codec, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true });
        return;
      }
      const data = bytes.subarray(9);
      const merged = codecConfig && keyframe ? new Uint8Array(codecConfig.length + data.length) : data;
      if (merged !== data) {
        merged.set(codecConfig);
        merged.set(data, codecConfig.length);
      }
      try {
        decoder.decode(new EncodedVideoChunk({ type: keyframe ? 'key' : 'delta', timestamp, data: merged }));
        waitingKeyframe = false;
        setStatus(statusText('live', '实时流'));
      } catch (error) {
        setStatus(`${statusText('error', '视频解码错误')}: ${error.message}`);
      }
    };
    socket.onerror = () => { if (currentGeneration === generation) setStatus(statusText('connectionError', '视频流连接错误')); };
    socket.onclose = () => {
      if (currentGeneration !== generation || !active.value) return;
      active.value = false;
      clearTimeout(stableTimer);
      stableTimer = undefined;
      detachTouch?.();
      detachTouch = undefined;
      if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height);
      if (reconnectAttempts < 5) {
        reconnectAttempts += 1;
        setStatus(`${statusText('reconnecting', '视频流已断开，正在重连')} (${reconnectAttempts}/5)`);
        reconnectTimer = setTimeout(() => start(canvas), Math.min(500 * reconnectAttempts, 2500));
      } else setStatus(lastSocketError ? `${statusText('error', '视频流错误')}: ${lastSocketError}` : statusText('disconnected', '视频流已断开'));
    };
    if (touchEnabled) detachTouch = attachTouch();
  }

  function diagnostics() {
    const now = Date.now();
    return {
      socketState: socket?.readyState ?? null,
      active: active.value,
      decoderState: decoder?.state ?? null,
      decodeQueueSize: decoder?.decodeQueueSize ?? null,
      receivedPackets,
      decodedFrames,
      drawnFrames,
      packetAgeMs: lastPacketAt ? now - lastPacketAt : null,
      decodedAgeMs: lastDecodedAt ? now - lastDecodedAt : null,
      drawnAgeMs: lastDrawnAt ? now - lastDrawnAt : null,
    };
  }

  onBeforeUnmount(stop);
  return { active, status, start, stop, diagnostics };
}
