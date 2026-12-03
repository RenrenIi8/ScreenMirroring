<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { ArrowLeft, Close, CopyDocument, DataBoard, FullScreen, HomeFilled, Minus } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { api } from '../../services/api';
import { useVideoStream } from '../../composables/useVideoStream';
import { translate } from '../../config/locales';
import { controlTargets, MULTI_CONTROL_STORAGE_KEY } from '../../services/multi-control';

const serial = new URLSearchParams(location.search).get('serial');
const deviceTitle = ref('');
const canvas = ref(null);
const scaleControlSelected = ref(false);
const language = ref(localStorage.getItem('language') || 'zh');
const theme = ref(localStorage.getItem('theme') === 'light' ? 'light' : 'dark');
const scalePercent = ref(100);
const viewportRef = ref(null);
const scrollRef = ref(null);
const canvasSize = reactive({ width: 0, height: 0 });
const viewportPadding = reactive({ horizontal: 36, vertical: 36 });
const scrollMetrics = reactive({ left: 0, top: 0, scrollWidth: 1, scrollHeight: 1, clientWidth: 1, clientHeight: 1 });
const fitScale = computed(() => {
  if (!canvasSize.width || !canvasSize.height) return 1;
  const availableWidth = Math.max(1, scrollMetrics.clientWidth - viewportPadding.horizontal);
  const availableHeight = Math.max(1, scrollMetrics.clientHeight - viewportPadding.vertical);
  return Math.min(availableWidth / canvasSize.width, availableHeight / canvasSize.height);
});
const displayScale = computed(() => fitScale.value * scalePercent.value / 100);
const canvasStyle = computed(() => ({
  width: `${Math.max(1, canvasSize.width * displayScale.value)}px`,
  height: `${Math.max(1, canvasSize.height * displayScale.value)}px`,
}));
const stageStyle = computed(() => ({
  width: `${Math.max(1, scrollMetrics.clientWidth - viewportPadding.horizontal, canvasSize.width * displayScale.value)}px`,
  height: `${Math.max(1, scrollMetrics.clientHeight - viewportPadding.vertical, canvasSize.height * displayScale.value)}px`,
}));
const horizontalScrollVisible = computed(() => scrollMetrics.scrollWidth > scrollMetrics.clientWidth + 1);
const verticalScrollVisible = computed(() => scrollMetrics.scrollHeight > scrollMetrics.clientHeight + 1);
const horizontalThumbStyle = computed(() => ({ width: `${Math.min(100, scrollMetrics.clientWidth / scrollMetrics.scrollWidth * 100)}%`, left: `${scrollMetrics.left / Math.max(1, scrollMetrics.scrollWidth - scrollMetrics.clientWidth) * (100 - Math.min(100, scrollMetrics.clientWidth / scrollMetrics.scrollWidth * 100))}%` }));
const verticalThumbStyle = computed(() => ({ height: `${Math.min(100, scrollMetrics.clientHeight / scrollMetrics.scrollHeight * 100)}%`, top: `${scrollMetrics.top / Math.max(1, scrollMetrics.scrollHeight - scrollMetrics.clientHeight) * (100 - Math.min(100, scrollMetrics.clientHeight / scrollMetrics.scrollHeight * 100))}%` }));
const t = (key) => translate(language.value, `preview${key[0].toUpperCase()}${key.slice(1)}`);
const appText = (key) => translate(language.value, key);
const preference = ref({ fps: 30, bitRate: 24000000, maxSize: null });
const keyboardInput = ref(null);
const composing = ref(false);
const copyPending = ref(false);
let clipboardCopyTimer;
const secondaryInputQueues = new Map();
let disposed = false;
function multiTargets() {
  const targets = controlTargets(serial);
  return [serial, ...targets.filter((targetSerial) => targetSerial !== serial)];
}
function queueSecondaryInput(targetSerial, operation, action) {
  if (disposed) return;
  const queue = secondaryInputQueues.get(targetSerial) || { pending: [], running: false };
  const item = { operation, action };
  const last = queue.pending[queue.pending.length - 1];
  if (action === 'MOVE' && last?.action === 'MOVE') last.operation = operation;
  else if ((action === 'UP' || action === 'CANCEL') && last?.action === 'MOVE') queue.pending[queue.pending.length - 1] = item;
  else queue.pending.push(item);
  secondaryInputQueues.set(targetSerial, queue);
  if (queue.running) return;
  queue.running = true;
  void (async () => {
    while (!disposed && queue.pending.length) {
      const next = queue.pending.shift();
      try { await next.operation(targetSerial); } catch { /* Keep primary input responsive if a secondary device is unavailable. */ }
    }
    queue.pending.length = 0;
    queue.running = false;
    if (secondaryInputQueues.get(targetSerial) === queue) secondaryInputQueues.delete(targetSerial);
  })();
}
async function sendToMultiTargets(operation, action = '') {
  const [primary, ...secondary] = multiTargets();
  if (!primary) throw new Error(appText('noControlDevice'));
  const result = await operation(primary);
  secondary.forEach((targetSerial) => queueSecondaryInput(targetSerial, operation, action));
  return result;
}
function sendMultiTouch(payload) {
  return sendToMultiTargets((targetSerial) => api.touch({ ...payload, targets: [targetSerial] }), payload.action);
}
const stream = useVideoStream(() => ({ serial, ...preference.value }), {
  sendTouch: sendMultiTouch,
  statusText: (key) => ({
    click: t('click'), connecting: t('streamConnecting'), connectionError: t('streamConnectionError'),
    disconnected: t('streamDisconnected'), reconnecting: t('streamReconnecting'), live: t('live'),
    unsupported: t('unsupported'), missing: t('missing'), error: t('error'),
  })[key],
});
const keycodes = {
  Backspace: 67, Tab: 61, Enter: 66, Escape: 111, ' ': 62, Delete: 112,
  ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22,
  Home: 3, End: 123, PageUp: 92, PageDown: 93,
  Shift: 59, Control: 113, Alt: 57, Meta: 117,
  ',': 55, '.': 56, '/': 76, ';': 74, "'": 75, '[': 71, ']': 72,
  '\\': 73, '`': 68, '-': 69, '=': 70,
};
for (let index = 0; index < 26; index += 1) keycodes[String.fromCharCode(65 + index)] = 29 + index;
for (let index = 0; index < 10; index += 1) keycodes[String(index)] = index === 0 ? 7 : 7 + index;
for (let index = 1; index <= 12; index += 1) keycodes[`F${index}`] = 130 + index;
const windowControls = window.screenMirror?.windowControls;
const windowMaximized = ref(false);
let removeMaximizedListener;
let resizeObserver;
let canvasAttributeObserver;
let dragState;
let removeClipboardListener;
let inputQueue = Promise.resolve();
let diagnosticTimer;
let diagnosticSequence = 0;

function logInputDiagnostic(record) {
  window.screenMirror?.logInputDiagnostic?.({ window: 'preview', serial, ...record });
}

function traceVideoAfterInput() {
  clearInterval(diagnosticTimer);
  const until = Date.now() + 6000;
  diagnosticTimer = setInterval(() => {
    logInputDiagnostic({ stage: 'video', ...stream.diagnostics() });
    if (Date.now() >= until) clearInterval(diagnosticTimer);
  }, 250);
}

function updateScrollMetrics() {
  const element = scrollRef.value;
  if (!element) return;
  const style = getComputedStyle(element);
  viewportPadding.horizontal = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  viewportPadding.vertical = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  if (canvas.value && (canvasSize.width !== canvas.value.width || canvasSize.height !== canvas.value.height)) {
    canvasSize.width = canvas.value.width;
    canvasSize.height = canvas.value.height;
  }
  scrollMetrics.left = element.scrollLeft;
  scrollMetrics.top = element.scrollTop;
  scrollMetrics.scrollWidth = Math.max(1, element.scrollWidth);
  scrollMetrics.scrollHeight = Math.max(1, element.scrollHeight);
  scrollMetrics.clientWidth = Math.max(1, element.clientWidth);
  scrollMetrics.clientHeight = Math.max(1, element.clientHeight);
}

function syncScroll() { updateScrollMetrics(); }

function scrollToTrack(axis, event) {
  const element = scrollRef.value;
  if (!element || event.target !== event.currentTarget) return;
  const rect = event.currentTarget.getBoundingClientRect();
  const coordinate = axis === 'x' ? event.clientX - rect.left : event.clientY - rect.top;
  const trackSize = axis === 'x' ? rect.width : rect.height;
  const viewport = axis === 'x' ? scrollMetrics.clientWidth : scrollMetrics.clientHeight;
  const full = axis === 'x' ? scrollMetrics.scrollWidth : scrollMetrics.scrollHeight;
  const thumbSize = trackSize * viewport / full;
  const target = Math.max(0, Math.min(trackSize - thumbSize, coordinate - thumbSize / 2));
  const value = target / Math.max(1, trackSize - thumbSize) * Math.max(0, full - viewport);
  if (axis === 'x') element.scrollLeft = value;
  else element.scrollTop = value;
  updateScrollMetrics();
}

function startScrollbarDrag(axis, event) {
  event.preventDefault();
  const element = scrollRef.value;
  if (!element) return;
  const track = event.currentTarget.parentElement.getBoundingClientRect();
  const trackSize = axis === 'x' ? track.width : track.height;
  const viewport = axis === 'x' ? scrollMetrics.clientWidth : scrollMetrics.clientHeight;
  const full = axis === 'x' ? scrollMetrics.scrollWidth : scrollMetrics.scrollHeight;
  const thumbSize = trackSize * viewport / full;
  dragState = { axis, start: axis === 'x' ? event.clientX : event.clientY, initial: axis === 'x' ? element.scrollLeft : element.scrollTop, travel: Math.max(1, trackSize - thumbSize), range: Math.max(0, full - viewport) };
  window.addEventListener('pointermove', moveScrollbarDrag);
  window.addEventListener('pointerup', stopScrollbarDrag, { once: true });
}

function moveScrollbarDrag(event) {
  if (!dragState || !scrollRef.value) return;
  const coordinate = dragState.axis === 'x' ? event.clientX : event.clientY;
  const value = dragState.initial + (coordinate - dragState.start) / dragState.travel * dragState.range;
  if (dragState.axis === 'x') scrollRef.value.scrollLeft = value;
  else scrollRef.value.scrollTop = value;
  updateScrollMetrics();
}

function stopScrollbarDrag() {
  dragState = undefined;
  window.removeEventListener('pointermove', moveScrollbarDrag);
}

async function connect() {
  if (!serial) { stream.status.value = t('missing'); return; }
  try {
    const devices = await api.listDevices();
    const listedDevice = devices.find((item) => item.serial === serial);
    deviceTitle.value = listedDevice?.model || listedDevice?.device || appText('device');
    const device = devices.find((item) => item.serial === serial && item.state === 'device');
    if (!device) { stream.status.value = t('offline'); return; }
    preference.value = (() => {
      try {
        const all = JSON.parse(localStorage.getItem('devicePreferences') || '{}');
        return { fps: 30, bitRate: 24000000, maxSize: null, ...all.__default__, ...all[serial] };
      } catch { return { fps: 30, bitRate: 24000000, maxSize: null }; }
    })();
    if (!preference.value.maxSize) {
      const size = await api.getScreenSize(serial);
      preference.value = { ...preference.value, maxSize: size.maxSize || Math.max(size.width, size.height) };
    }
    stream.stop();
    stream.start(canvas.value);
  } catch (error) {
    stream.status.value = `${t('error')}: ${error.message}`;
  }
}

function onStorage(event) {
  if (event.key === 'language' && event.newValue) language.value = event.newValue;
  if (event.key === 'theme') {
    theme.value = event.newValue === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme.value;
  }
  if (event.key === 'devicePreferences') void connect();
  if (event.key === MULTI_CONTROL_STORAGE_KEY) logInputDiagnostic({ stage: 'multi-control-state', state: event.newValue || '{}' });
}

function setScale(value) {
  scalePercent.value = Math.max(25, Math.min(500, Number(value)));
  void nextTick(updateScrollMetrics);
}
function clearScaleControlSelection() { scaleControlSelected.value = false; }
function selectScaleControl() { scaleControlSelected.value = true; }
function onPreviewWheel(event) {
  if (!scaleControlSelected.value || event.deltaY === 0) return;
  event.preventDefault();
  setScale(scalePercent.value + (event.deltaY < 0 ? 5 : -5));
}
function minimizeWindow() { windowControls?.minimize(); }
async function toggleMaximize() {
  if (windowControls) windowMaximized.value = await windowControls.toggleMaximize();
}
function closeWindow() { windowControls?.close(); }

function focusKeyboard() {
  keyboardInput.value?.focus({ preventScroll: true });
}

function readHostClipboard() {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function') return navigator.clipboard.readText()
    .catch(() => window.screenMirror?.readClipboard?.());
  if (typeof window.screenMirror?.readClipboard === 'function') return window.screenMirror.readClipboard();
  throw new Error(appText('clipboardReadError'));
}

function writeHostClipboard(text) {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') return navigator.clipboard.writeText(text)
    .catch(() => new Promise((resolve, reject) => {
      setTimeout(() => window.screenMirror?.writeClipboard?.(text)?.then(resolve, reject), 0);
    }));
  if (typeof window.screenMirror?.writeClipboard === 'function') return new Promise((resolve, reject) => {
    setTimeout(() => window.screenMirror.writeClipboard(text).then(resolve, reject), 0);
  });
  return Promise.reject(new Error(appText('clipboardWriteError')));
}

async function pasteFromHost() {
  try {
    const text = await readHostClipboard();
    if (text) await enqueueInput(() => sendToMultiTargets((targetSerial) => api.setClipboard({ serial: targetSerial, text, paste: true })));
  } catch (error) { ElMessage.error(error.message); }
}

function onDeviceClipboard(text) {
  if (!copyPending.value) return;
  copyPending.value = false;
  clearTimeout(clipboardCopyTimer);
  void writeHostClipboard(text).catch((error) => ElMessage.error(error.message));
}

function isKeyboardInput(target) { return target === keyboardInput.value; }

function enqueueInput(task) {
  const next = inputQueue.then(() => (disposed ? undefined : task()), () => (disposed ? undefined : task()));
  inputQueue = next.catch(() => {});
  return next;
}

function sendKeyPair(keycode, metaState, repeat = 0) {
  const diagnosticId = `${Date.now()}-${++diagnosticSequence}`;
  logInputDiagnostic({ stage: 'renderer-key-start', id: diagnosticId, keycode, metaState });
  traceVideoAfterInput();
  const startedAt = performance.now();
  return enqueueInput(() => sendToMultiTargets((targetSerial) => api.sendKey({ serial: targetSerial, keycode, metaState, repeat, diagnosticId })))
    .then((result) => {
      logInputDiagnostic({ stage: 'renderer-key-complete', id: diagnosticId, elapsedMs: Math.round(performance.now() - startedAt) });
      return result;
    }, (error) => {
      logInputDiagnostic({ stage: 'renderer-key-error', id: diagnosticId, elapsedMs: Math.round(performance.now() - startedAt), error: error.message });
      throw error;
    });
}

function sendNavigationKey(keycode) {
  if (!stream.active.value) return;
  void sendKeyPair(keycode).catch((error) => ElMessage.error(error.message));
}

function sendComposedText(text) {
  if (!text || !stream.active.value) return;
  void enqueueInput(() => sendToMultiTargets((targetSerial) => api.sendText({ serial: targetSerial, text }))).catch((error) => ElMessage.error(error.message));
}

function onKeyboardInput(event) {
  if (composing.value || event.isComposing) return;
  const value = event.target.value;
  if (value) sendComposedText(value);
  event.target.value = '';
}

function onCompositionStart() { composing.value = true; }
function onCompositionEnd(event) {
  composing.value = false;
  sendComposedText(event.data || event.target.value);
  event.target.value = '';
}

function onPreviewKeyDown(event) {
  if (!stream.active.value || event.isComposing) return;
  const key = event.key;
  if ((event.altKey && (key === 'Tab' || key === 'F4'))
    || (event.metaKey && key === 'Tab')
    || (event.ctrlKey && event.shiftKey && key === 'Escape')
    || (event.ctrlKey && event.altKey && key === 'Delete')) return;
  const metaState = (event.shiftKey ? 0x41 : 0) | (event.altKey ? 0x12 : 0) | (event.ctrlKey ? 0x3000 : 0) | (event.metaKey ? 0x30000 : 0);
  const keycode = keycodes[key] ?? keycodes[key.toUpperCase()];
  const shortcut = event.ctrlKey || event.metaKey;
  const lowerKey = key.toLowerCase();
  if ((shortcut && lowerKey === 'v') || (key === 'Insert' && event.shiftKey && !shortcut)) {
    event.preventDefault();
    if (!event.repeat) void pasteFromHost();
    return;
  }
  if (shortcut && (lowerKey === 'c' || lowerKey === 'x' || key === 'Insert')) {
    event.preventDefault();
    if (!event.repeat) {
      const copyKeycode = key === 'Insert' ? keycodes.C : keycode;
      if (copyKeycode === undefined) return;
      copyPending.value = true;
      clearTimeout(clipboardCopyTimer);
      clipboardCopyTimer = setTimeout(() => { copyPending.value = false; }, 3000);
      void sendKeyPair(copyKeycode, metaState).catch((error) => {
        copyPending.value = false;
        clearTimeout(clipboardCopyTimer);
        ElMessage.error(error.message);
      });
    }
    return;
  }
  if (key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta') {
    event.preventDefault();
    return;
  }
  if (isKeyboardInput(event.target) && key.length === 1 && !shortcut && !event.altKey) return;
  if (!shortcut && !event.altKey && key.length === 1) {
    event.preventDefault();
    sendComposedText(key);
    return;
  }
  if (keycode === undefined) return;
  event.preventDefault();
  void sendKeyPair(keycode, metaState, event.repeat ? 1 : 0).catch((error) => ElMessage.error(error.message));
}

onMounted(async () => {
  document.documentElement.dataset.theme = theme.value;
  window.addEventListener('storage', onStorage);
  window.addEventListener('keydown', onPreviewKeyDown, true);
  removeClipboardListener = window.screenMirror?.onClipboard?.((payload) => {
    if (payload?.serial === serial) onDeviceClipboard(payload.text || '');
  });
  if (windowControls) {
    windowMaximized.value = await windowControls.isMaximized();
    removeMaximizedListener = windowControls.onMaximizedChange((value) => { windowMaximized.value = value; });
  }
  resizeObserver = new ResizeObserver(updateScrollMetrics);
  resizeObserver.observe(viewportRef.value);
  resizeObserver.observe(scrollRef.value);
  resizeObserver.observe(canvas.value);
  canvasAttributeObserver = new MutationObserver(updateScrollMetrics);
  canvasAttributeObserver.observe(canvas.value, { attributes: true, attributeFilter: ['width', 'height'] });
  window.addEventListener('resize', updateScrollMetrics);
  void connect();
});
onBeforeUnmount(() => {
  disposed = true;
  secondaryInputQueues.forEach((queue) => { queue.pending.length = 0; });
  secondaryInputQueues.clear();
  clearInterval(diagnosticTimer);
  clearTimeout(clipboardCopyTimer);
  removeClipboardListener?.();
  window.removeEventListener('storage', onStorage);
  window.removeEventListener('keydown', onPreviewKeyDown, true);
  removeMaximizedListener?.();
  resizeObserver?.disconnect();
  canvasAttributeObserver?.disconnect();
  window.removeEventListener('resize', updateScrollMetrics);
  window.removeEventListener('pointermove', moveScrollbarDrag);
});
</script>

<template>
  <main class="preview-page" @pointerdown.capture="clearScaleControlSelection">
    <header class="preview-titlebar">
      <div class="preview-brand"><span class="preview-brand-mark"><el-icon><DataBoard /></el-icon></span><strong class="preview-device-serial" :title="deviceTitle">{{ deviceTitle || appText('device') }}</strong></div>
      <div class="preview-toolbar" @mousedown.stop @pointerdown="selectScaleControl" @wheel="onPreviewWheel">
        <span class="preview-scale-label">{{ t('scale') }} {{ scalePercent }}%</span>
        <el-slider :model-value="scalePercent" :min="25" :max="500" :step="5" :show-tooltip="false" :aria-label="t('scale')" @input="setScale" />
      </div>
      <div v-if="windowControls" class="window-controls preview-window-controls" @mousedown.stop>
        <el-tooltip :content="t('minimizeWindow')"><el-button text :aria-label="t('minimizeWindow')" @click="minimizeWindow"><el-icon><Minus /></el-icon></el-button></el-tooltip>
        <el-tooltip :content="windowMaximized ? t('restoreWindow') : t('maximizeWindow')"><el-button text :aria-label="windowMaximized ? t('restoreWindow') : t('maximizeWindow')" @click="toggleMaximize"><el-icon><component :is="windowMaximized ? CopyDocument : FullScreen" /></el-icon></el-button></el-tooltip>
        <el-tooltip :content="t('closeWindow')"><el-button text class="window-close" :aria-label="t('closeWindow')" @click="closeWindow"><el-icon><Close /></el-icon></el-button></el-tooltip>
      </div>
      <textarea ref="keyboardInput" class="preview-keyboard-input" tabindex="0" aria-hidden="true"
        @input="onKeyboardInput" @compositionstart="onCompositionStart" @compositionend="onCompositionEnd" />
    </header>
    <div ref="viewportRef" class="preview-viewport">
      <div ref="scrollRef" class="preview-screen" @scroll="syncScroll">
        <div class="preview-canvas-stage" :style="stageStyle"><canvas ref="canvas" class="preview-canvas" :style="canvasStyle" @pointerdown="focusKeyboard" /></div>
      </div>
      <div class="preview-device-controls">
        <el-button circle :aria-label="t('back')" @pointerdown.stop @click="sendNavigationKey(4)"><el-icon><ArrowLeft /></el-icon></el-button>
        <el-button circle :aria-label="t('home')" @pointerdown.stop @click="sendNavigationKey(3)"><el-icon><HomeFilled /></el-icon></el-button>
      </div>
      <div v-if="!stream.active.value" class="preview-message">{{ stream.status.value || t('connecting') }}</div>
      <div v-if="horizontalScrollVisible" class="preview-scrollbar preview-scrollbar-x" @pointerdown="scrollToTrack('x', $event)"><div class="preview-scrollbar-thumb" :style="horizontalThumbStyle" @pointerdown.stop="startScrollbarDrag('x', $event)" /></div>
      <div v-if="verticalScrollVisible" class="preview-scrollbar preview-scrollbar-y" @pointerdown="scrollToTrack('y', $event)"><div class="preview-scrollbar-thumb" :style="verticalThumbStyle" @pointerdown.stop="startScrollbarDrag('y', $event)" /></div>
    </div>
  </main>
</template>
