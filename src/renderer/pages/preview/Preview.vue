<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { Close, CopyDocument, DataBoard, FullScreen, Minus } from '@element-plus/icons-vue';
import { api } from '../../services/api';
import { useVideoStream } from '../../composables/useVideoStream';
import { translate } from '../../config/locales';

const serial = new URLSearchParams(location.search).get('serial');
const canvas = ref(null);
const language = ref(localStorage.getItem('language') || 'zh');
const theme = ref(localStorage.getItem('theme') === 'light' ? 'light' : 'dark');
const scalePercent = ref(100);
const viewportRef = ref(null);
const scrollRef = ref(null);
const canvasSize = reactive({ width: 0, height: 0 });
const scrollMetrics = reactive({ left: 0, top: 0, scrollWidth: 1, scrollHeight: 1, clientWidth: 1, clientHeight: 1 });
const fitScale = computed(() => {
  if (!canvasSize.width || !canvasSize.height) return 1;
  const availableWidth = Math.max(1, scrollMetrics.clientWidth - 36);
  const availableHeight = Math.max(1, scrollMetrics.clientHeight - 36);
  return Math.min(availableWidth / canvasSize.width, availableHeight / canvasSize.height);
});
const displayScale = computed(() => fitScale.value * scalePercent.value / 100);
const canvasStyle = computed(() => ({
  width: `${Math.max(1, canvasSize.width * displayScale.value)}px`,
  height: `${Math.max(1, canvasSize.height * displayScale.value)}px`,
}));
const stageStyle = computed(() => ({
  width: `${Math.max(1, scrollMetrics.clientWidth - 36, canvasSize.width * displayScale.value)}px`,
  height: `${Math.max(1, scrollMetrics.clientHeight - 36, canvasSize.height * displayScale.value)}px`,
}));
const horizontalScrollVisible = computed(() => scrollMetrics.scrollWidth > scrollMetrics.clientWidth + 1);
const verticalScrollVisible = computed(() => scrollMetrics.scrollHeight > scrollMetrics.clientHeight + 1);
const horizontalThumbStyle = computed(() => ({ width: `${Math.min(100, scrollMetrics.clientWidth / scrollMetrics.scrollWidth * 100)}%`, left: `${scrollMetrics.left / Math.max(1, scrollMetrics.scrollWidth - scrollMetrics.clientWidth) * (100 - Math.min(100, scrollMetrics.clientWidth / scrollMetrics.scrollWidth * 100))}%` }));
const verticalThumbStyle = computed(() => ({ height: `${Math.min(100, scrollMetrics.clientHeight / scrollMetrics.scrollHeight * 100)}%`, top: `${scrollMetrics.top / Math.max(1, scrollMetrics.scrollHeight - scrollMetrics.clientHeight) * (100 - Math.min(100, scrollMetrics.clientHeight / scrollMetrics.scrollHeight * 100))}%` }));
const t = (key) => translate(language.value, `preview${key[0].toUpperCase()}${key.slice(1)}`);
const preference = ref({ fps: 30, bitRate: 24000000, maxSize: null });
const stream = useVideoStream(() => ({ serial, ...preference.value }));
const windowControls = window.screenMirror?.windowControls;
const windowMaximized = ref(false);
let removeMaximizedListener;
let resizeObserver;
let canvasAttributeObserver;
let dragState;

function updateScrollMetrics() {
  const element = scrollRef.value;
  if (!element) return;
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
    const device = (await api.listDevices()).find((item) => item.serial === serial && item.state === 'device');
    if (!device) { stream.status.value = t('offline'); return; }
    preference.value = (() => {
      try {
        const all = JSON.parse(localStorage.getItem('devicePreferences') || '{}');
        return { fps: 30, bitRate: 24000000, maxSize: null, ...all.__default__, ...all[serial] };
      } catch { return { fps: 30, bitRate: 24000000, maxSize: null }; }
    })();
    stream.stop();
    if (preference.value.visible === false) {
      stream.status.value = t('hidden');
      return;
    }
    preference.value = { ...preference.value, maxSize: preference.value.maxSize || device.screenMaxSize || Math.max(device.screenWidth || 1080, device.screenHeight || 2400) };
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
}

function setScale(value) {
  scalePercent.value = Number(value);
  void nextTick(updateScrollMetrics);
}
function minimizeWindow() { windowControls?.minimize(); }
async function toggleMaximize() {
  if (windowControls) windowMaximized.value = await windowControls.toggleMaximize();
}
function closeWindow() { windowControls?.close(); }

onMounted(async () => {
  document.documentElement.dataset.theme = theme.value;
  window.addEventListener('storage', onStorage);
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
  window.removeEventListener('storage', onStorage);
  removeMaximizedListener?.();
  resizeObserver?.disconnect();
  canvasAttributeObserver?.disconnect();
  window.removeEventListener('resize', updateScrollMetrics);
  window.removeEventListener('pointermove', moveScrollbarDrag);
});
</script>

<template>
  <main class="preview-page">
    <header class="preview-titlebar">
      <div class="preview-brand"><span class="preview-brand-mark"><el-icon><DataBoard /></el-icon></span><strong>ScreenDock</strong></div>
      <div class="preview-toolbar" @mousedown.stop>
        <span class="preview-scale-label">{{ t('scale') }} {{ scalePercent }}%</span>
        <el-slider :model-value="scalePercent" :min="25" :max="250" :step="5" :show-tooltip="false" aria-label="Preview scale" @input="setScale" />
      </div>
      <div v-if="windowControls" class="window-controls preview-window-controls" @mousedown.stop>
        <el-tooltip :content="t('minimizeWindow')"><el-button text aria-label="Minimize" @click="minimizeWindow"><el-icon><Minus /></el-icon></el-button></el-tooltip>
        <el-tooltip :content="windowMaximized ? t('restoreWindow') : t('maximizeWindow')"><el-button text :aria-label="windowMaximized ? 'Restore' : 'Maximize'" @click="toggleMaximize"><el-icon><component :is="windowMaximized ? CopyDocument : FullScreen" /></el-icon></el-button></el-tooltip>
        <el-tooltip :content="t('closeWindow')"><el-button text class="window-close" aria-label="Close" @click="closeWindow"><el-icon><Close /></el-icon></el-button></el-tooltip>
      </div>
    </header>
    <div ref="viewportRef" class="preview-viewport">
      <div ref="scrollRef" class="preview-screen" @scroll="syncScroll">
        <div class="preview-canvas-stage" :style="stageStyle"><canvas ref="canvas" class="preview-canvas" :style="canvasStyle" /></div>
      </div>
      <div v-if="!stream.active.value" class="preview-message">{{ stream.status.value || t('connecting') }}</div>
      <div v-if="horizontalScrollVisible" class="preview-scrollbar preview-scrollbar-x" @pointerdown="scrollToTrack('x', $event)"><div class="preview-scrollbar-thumb" :style="horizontalThumbStyle" @pointerdown.stop="startScrollbarDrag('x', $event)" /></div>
      <div v-if="verticalScrollVisible" class="preview-scrollbar preview-scrollbar-y" @pointerdown="scrollToTrack('y', $event)"><div class="preview-scrollbar-thumb" :style="verticalThumbStyle" @pointerdown.stop="startScrollbarDrag('y', $event)" /></div>
    </div>
  </main>
</template>
