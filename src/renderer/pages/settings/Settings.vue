<script setup>
const props = defineProps({
  devices: { type: Array, default: () => [] },
  onlineDevices: { type: Array, default: () => [] },
  theme: { type: String, required: true },
  language: { type: String, required: true },
  t: { type: Function, required: true },
  defaultPref: { type: Function, required: true },
  prefFor: { type: Function, required: true },
  resolutionDraft: { type: Function, required: true },
  setTheme: { type: Function, required: true },
  setLanguage: { type: Function, required: true },
  applyDefault: { type: Function, required: true },
  restoreDefaultResolutions: { type: Function, required: true },
  applyResolution: { type: Function, required: true },
});
</script>

<template>
  <div class="settings-head"><div><span class="eyebrow">WORKSPACE</span><h2>{{ props.t('settings') }}</h2><p>{{ props.t('settingsHint') }}</p></div></div>
  <el-card shadow="never" class="settings-card"><template #header><strong>{{ props.t('general') }}</strong></template>
    <el-row :gutter="18"><el-col :xs="24" :sm="12" :lg="8"><el-form-item :label="props.t('theme')"><el-select :model-value="props.theme" @change="props.setTheme"><el-option value="dark" :label="props.t('dark')" /><el-option value="light" :label="props.t('light')" /></el-select></el-form-item></el-col><el-col :xs="24" :sm="12" :lg="8"><el-form-item :label="props.t('language')"><el-select :model-value="props.language" @change="props.setLanguage"><el-option value="zh" :label="props.t('languageZh')" /><el-option value="en" :label="props.t('languageEn')" /></el-select></el-form-item></el-col><el-col :xs="24" :sm="12" :lg="8"><el-form-item :label="props.t('fps')"><el-select :model-value="props.defaultPref().fps" @change="props.applyDefault({ fps: Number($event) })"><el-option v-for="value in [15, 24, 30, 45, 60]" :key="value" :value="value" :label="`${value} FPS`" /></el-select></el-form-item></el-col><el-col :xs="24" :sm="12" :lg="8"><el-form-item :label="props.t('quality')"><el-select :model-value="props.defaultPref().bitRate" @change="props.applyDefault({ bitRate: Number($event) })"><el-option :value="8000000" :label="`${props.t('standard')} · 8 Mbps`" /><el-option :value="16000000" :label="`${props.t('high')} · 16 Mbps`" /><el-option :value="24000000" :label="`${props.t('ultra')} · 24 Mbps`" /></el-select></el-form-item></el-col></el-row>
  </el-card>
  <el-card shadow="never" class="settings-card"><template #header><div class="device-settings-heading"><div><strong>{{ props.t('deviceSettings') }}</strong><p>{{ props.t('deviceSettingsHint') }}</p></div><el-button :disabled="!props.onlineDevices.length" @click="props.restoreDefaultResolutions">{{ props.t('restoreDefaultResolution') }}</el-button></div></template>
    <div v-if="!props.devices.length" class="settings-empty">{{ props.t('noDeviceSettings') }}</div><el-table v-else :data="props.devices" stripe><el-table-column prop="model" :label="props.t('devices')" min-width="150" /><el-table-column prop="serial" label="Serial" min-width="230" /><el-table-column :label="props.t('phoneResolution')" width="150"><template #default="{ row }">{{ row.screenWidth && row.screenHeight ? `${row.screenWidth} × ${row.screenHeight}` : '—' }}</template></el-table-column><el-table-column :label="props.t('resolution')" min-width="280"><template #default="{ row }"><div class="resolution-editor"><el-input-number v-model="props.resolutionDraft(row).width" :min="240" :max="7680" controls-position="right" :disabled="row.state !== 'device'" /><span>×</span><el-input-number v-model="props.resolutionDraft(row).height" :min="240" :max="7680" controls-position="right" :disabled="row.state !== 'device'" /><el-button type="primary" :disabled="row.state !== 'device'" @click="props.applyResolution(row)">{{ props.t('apply') }}</el-button></div></template></el-table-column><el-table-column :label="props.t('display')" width="120"><template #default="{ row }"><el-switch :model-value="props.prefFor(row.serial).visible !== false" @change="props.applyDefault({ visible: $event })" /></template></el-table-column></el-table>
  </el-card>
</template>
