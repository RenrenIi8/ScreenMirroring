<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { TopRight, Close, Delete, Iphone, VideoPlay } from '@element-plus/icons-vue';
import { api, isWifiDevice } from '../../services/api';
import { useVideoStream } from '../../composables/useVideoStream';

const props = defineProps({
  device: { type: Object, required: true },
  preference: { type: Object, required: true },
  t: { type: Function, required: true },
  touchEnabled: { type: Boolean, default: true },
  allowPreview: { type: Boolean, default: true },
  independentPreview: { type: Boolean, default: false },
  allowOpen: { type: Boolean, default: true },
  allowRemove: { type: Boolean, default: true },
});
const emit = defineEmits(['remove', 'open']);
const canvas = ref(null);
const streamConfig = computed(() => ({
  serial: props.device.serial,
  fps: props.preference.fps,
  bitRate: props.preference.bitRate,
  maxSize: props.preference.maxSize || props.device.screenMaxSize || Math.max(props.device.screenWidth || 1080, props.device.screenHeight || 2400),
}));
const stream = useVideoStream(() => streamConfig.value, {
  touch: props.touchEnabled,
  statusText: (key) => ({
    click: props.t('preview'),
    connecting: props.t('previewStreamConnecting'),
    connectionError: props.t('previewStreamConnectionError'),
    disconnected: props.t('previewStreamDisconnected'),
    reconnecting: props.t('previewStreamReconnecting'),
    live: props.t('previewLive'),
    unsupported: props.t('previewUnsupported'),
    missing: props.t('previewMissing'),
    error: props.t('previewError'),
  })[key],
});

function start() { if (props.allowPreview) stream.start(canvas.value); }
function stop() { stream.stop(); }
function openPreview() { api.openDeviceWindow(props.device.serial); emit('open'); }

watch(() => [props.preference.fps, props.preference.bitRate, props.preference.maxSize, props.allowPreview, props.independentPreview], async ([, , , allowPreview, independentPreview], oldValue) => {
  if (!allowPreview || independentPreview) stream.stop();
  else if (stream.active.value && oldValue && (oldValue[0] !== props.preference.fps || oldValue[1] !== props.preference.bitRate || oldValue[2] !== props.preference.maxSize)) {
    stream.stop();
    await nextTick();
    stream.start(canvas.value);
  }
});

</script>

<template>
  <el-card class="device-card" :class="{ 'device-card-independent': independentPreview }" shadow="never">
    <template #header>
      <div class="device-card-heading">
        <div class="device-ident">
          <el-icon class="device-symbol"><Iphone /></el-icon>
          <div class="device-name"><strong>{{ device.model }}</strong><span>{{ device.serial }}</span></div>
        </div>
        <div class="device-actions">
          <el-tag size="small" effect="plain" :type="isWifiDevice(device) ? 'primary' : 'success'">{{ isWifiDevice(device) ? t('wifi') : t('usb') }}</el-tag>
          <el-tooltip v-if="allowOpen" :content="t('open')"><el-button circle text @click="openPreview"><el-icon><TopRight /></el-icon></el-button></el-tooltip>
          <el-tooltip v-if="allowRemove" :content="t('remove')"><el-button circle text type="danger" @click="emit('remove', device)"><el-icon><Delete /></el-icon></el-button></el-tooltip>
        </div>
      </div>
    </template>
    <div class="screen-frame" :class="{ 'screen-frame-active': stream.active.value }" @click.self="start">
      <canvas ref="canvas" class="screen-canvas" @click="allowPreview && !stream.active.value && start()"></canvas>
      <div v-if="!stream.active.value" class="screen-placeholder" :class="{ 'screen-placeholder-static': !allowPreview }" @click="start">
        <el-icon><VideoPlay /></el-icon>
        <span>{{ !allowPreview ? t('gridDisplayOnly') : stream.status.value }}</span>
      </div>
    </div>
    <div class="device-card-footer">
      <span class="device-resolution">{{ device.screenWidth || '—' }} × {{ device.screenHeight || '—' }}</span>
      <span class="stream-status" :class="{ live: stream.active.value }"><i></i>{{ stream.status.value }}</span>
      <el-button v-if="stream.active.value" size="small" plain @click="stop"><el-icon><Close /></el-icon>{{ t('close') }}</el-button>
    </div>
  </el-card>
</template>
