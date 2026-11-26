<script setup>
import { Connection, DataBoard, Delete, Grid, List, Plus, Refresh, VideoPlay } from '@element-plus/icons-vue';
import DevicePreview from '../../components/device/DevicePreview.vue';
import { isWifiDevice } from '../../services/api';

const props = defineProps({
  devices: { type: Array, default: () => [] },
  status: { type: String, default: '' },
  statusError: { type: Boolean, default: false },
  viewMode: { type: String, default: 'list' },
  t: { type: Function, required: true },
  preferenceFor: { type: Function, required: true },
  refreshDevices: { type: Function, required: true },
  openDevice: { type: Function, required: true },
  removeDevice: { type: Function, required: true },
});
const emit = defineEmits(['add-wifi', 'change-view']);
</script>

<template>
  <div class="content-head">
    <div><span class="eyebrow">LIVE WORKSPACE</span><h2>{{ props.t('wall') }}</h2></div>
    <div class="head-actions">
      <el-badge :value="props.devices.length" class="device-count"><el-button circle><el-icon><Connection /></el-icon></el-button></el-badge>
      <el-button type="primary" @click="emit('add-wifi')"><el-icon><Plus /></el-icon>{{ props.t('addWifi') }}</el-button>
      <el-button @click="props.refreshDevices"><el-icon><Refresh /></el-icon>{{ props.t('refresh') }}</el-button>
      <el-button-group>
        <el-button :type="props.viewMode === 'list' ? 'primary' : ''" :title="props.t('list')" @click="emit('change-view', 'list')"><el-icon><List /></el-icon></el-button>
        <el-button :type="props.viewMode === 'grid' ? 'primary' : ''" :title="props.t('grid')" @click="emit('change-view', 'grid')"><el-icon><Grid /></el-icon></el-button>
      </el-button-group>
    </div>
  </div>
  <el-alert :title="props.status" :type="props.statusError ? 'error' : 'info'" :closable="false" show-icon class="status-alert"><template #default><span class="stream-mode">H.264 · WebCodecs</span></template></el-alert>
  <el-empty v-if="!props.devices.length" :description="props.t('noDevicesHint')"><template #image><el-icon class="empty-icon"><VideoPlay /></el-icon></template><template #default><strong>{{ props.t('noDevices') }}</strong></template></el-empty>
  <div v-else-if="props.viewMode === 'list'" class="online-device-list">
    <el-card v-for="device in props.devices" :key="device.serial" shadow="never" class="online-device-row">
      <div class="online-device-info"><el-icon><DataBoard /></el-icon><div><strong>{{ device.model }}</strong><small>{{ device.serial }}</small></div></div>
      <el-tag :type="device.state === 'device' ? 'success' : 'info'" effect="plain">{{ device.state === 'device' ? props.t('online') : device.state }}</el-tag>
      <el-tag size="small" effect="plain">{{ isWifiDevice(device) ? props.t('wifi') : props.t('usb') }}</el-tag>
      <div class="online-device-actions"><el-tooltip :content="props.t('open')"><el-button circle @click="props.openDevice(device.serial)"><el-icon><VideoPlay /></el-icon></el-button></el-tooltip><el-tooltip :content="props.t('remove')"><el-button circle type="danger" @click="props.removeDevice(device)"><el-icon><Delete /></el-icon></el-button></el-tooltip></div>
    </el-card>
  </div>
  <div v-else class="device-grid"><DevicePreview v-for="device in props.devices" :key="device.serial" :device="device" :preference="props.preferenceFor(device.serial)" :t="props.t" :touch-enabled="false" :allow-open="false" :allow-remove="false" /></div>
</template>
