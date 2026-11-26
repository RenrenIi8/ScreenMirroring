import { onBeforeUnmount, ref } from 'vue';
import { api } from '../services/api';

const defaultStatus = '点击预览';

export function useVideoStream(configSource, options = {}) {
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
  let lastMoveSentAt = 0;
  let activeSerial = '';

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
      if (next && context && canvas) context.drawImage(next, 0, 0, canvas.width, canvas.height);
      next?.close();
    });
  };

  const sendTouch = (payload) => api.touch(payload);

  async function flushTouches() {
    if (sendingTouches) return;
    sendingTouches = true;
    try {
      while (touchQueue.length) {
        if (touchQueue[0].action === 'MOVE' && lastMoveSentAt) {
          const delay = 1000 / 30 - (performance.now() - lastMoveSentAt);
          if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        }
        const payload = touchQueue.shift();
        try { await sendTouch(payload); } catch { /* reconnecting stream */ }
        if (payload.action === 'MOVE') lastMoveSentAt = performance.now();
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
    const payload = { serial: activeSerial, action, x: point.x, y: point.y };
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
      output: (frame) => drawLatest(frame),
      error: (error) => setStatus(`视频解码错误: ${error.message}`),
    });
    decoder.configure({ codec, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true });
  }

  function stop() {
    generation += 1;
    active.value = false;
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
    setStatus(defaultStatus);
    if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height);
  }

  function start(targetCanvas) {
    if (active.value || !targetCanvas || !window.VideoDecoder) {
      if (!window.VideoDecoder) setStatus('当前环境不支持实时视频解码');
      return;
    }
    canvas = targetCanvas;
    const { serial, fps = 30, bitRate = 24000000, maxSize = null } = getConfig();
    if (!serial) {
      setStatus('未指定设备');
      return;
    }
    activeSerial = serial;
    context = canvas.getContext('2d', { alpha: false, desynchronized: true });
    active.value = true;
    const currentGeneration = ++generation;
    setStatus('正在连接视频流…');
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    // The Electron hot-reload page is served by Vite on 5173. Its HTTP API
    // proxy works, but WebSocket upgrades are not reliable on all Vite/Electron
    // combinations, so connect the stream to the local stream server directly.
    const streamHost = location.port === '5173' ? '127.0.0.1:3210' : location.host;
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
        } else if (message.type === 'error') setStatus(`视频流错误: ${message.message}`);
        return;
      }
      if (!decoder) return;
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
        setStatus('实时流');
      } catch (error) {
        setStatus(`视频解码错误: ${error.message}`);
      }
    };
    socket.onerror = () => { if (currentGeneration === generation) setStatus('视频流连接错误'); };
    socket.onclose = () => {
      if (currentGeneration !== generation || !active.value) return;
      active.value = false;
      detachTouch?.();
      detachTouch = undefined;
      setStatus('视频流已断开');
    };
    if (touchEnabled) detachTouch = attachTouch();
  }

  onBeforeUnmount(stop);
  return { active, status, start, stop };
}
