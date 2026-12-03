<script setup>
const props = defineProps({
  devices: { type: Array, default: () => [] },
  theme: { type: String, required: true },
  language: { type: String, required: true },
  t: { type: Function, required: true },
  defaultPref: { type: Function, required: true },
  resolutionDraft: { type: Function, required: true },
  setTheme: { type: Function, required: true },
  setLanguage: { type: Function, required: true },
  applyDefault: { type: Function, required: true },
  restoreDefaults: { type: Function, required: true },
  restoringDefaults: { type: Boolean, default: false },
  applyResolution: { type: Function, required: true },
});
</script>

<template>
  <div class="settings-head">
    <div><span class="eyebrow">{{ props.t('workspace') }}</span><h2>{{ props.t('settings') }}</h2><p>{{ props.t('settingsHint') }}</p></div>
  </div>
  <el-card shadow="never" class="settings-card">
    <template #header><strong>{{ props.t('general') }}</strong></template>
    <el-form label-position="top" class="settings-fields">
      <el-form-item :label="props.t('theme')">
        <el-select :model-value="props.theme" @change="props.setTheme">
          <el-option value="dark" :label="props.t('dark')" /><el-option value="light" :label="props.t('light')" />
        </el-select>
      </el-form-item>
      <el-form-item :label="props.t('language')">
        <el-select :model-value="props.language" @change="props.setLanguage">
          <el-option value="zh" :label="props.t('languageZh')" /><el-option value="en" :label="props.t('languageEn')" />
        </el-select>
      </el-form-item>
      <el-form-item :label="props.t('fps')">
        <el-select :model-value="props.defaultPref().fps" :disabled="props.restoringDefaults" @change="props.applyDefault({ fps: Number($event) })">
          <el-option v-for="value in [15, 24, 30, 45, 60]" :key="value" :value="value" :label="`${value} FPS`" />
        </el-select>
      </el-form-item>
      <el-form-item :label="props.t('quality')">
        <el-select :model-value="props.defaultPref().bitRate" :disabled="props.restoringDefaults" @change="props.applyDefault({ bitRate: Number($event) })">
          <el-option :value="8000000" :label="`${props.t('standard')} · 8 Mbps`" /><el-option :value="16000000" :label="`${props.t('high')} · 16 Mbps`" /><el-option :value="24000000" :label="`${props.t('ultra')} · 24 Mbps`" />
        </el-select>
      </el-form-item>
    </el-form>
  </el-card>
  <el-card shadow="never" class="settings-card">
    <template #header>
      <div class="device-settings-heading">
        <div><strong>{{ props.t('deviceSettings') }}</strong><p>{{ props.t('deviceSettingsHint') }}</p></div>
        <el-button :loading="props.restoringDefaults" @click="props.restoreDefaults">{{ props.t('restoreDefaults') }}</el-button>
      </div>
    </template>
    <div v-if="!props.devices.length" class="settings-empty">{{ props.t('noDeviceSettings') }}</div>
    <el-table v-else :data="props.devices" stripe class="device-settings-table">
      <el-table-column prop="model" :label="props.t('devices')" min-width="110" show-overflow-tooltip />
      <el-table-column prop="serial" :label="props.t('serial')" min-width="150" show-overflow-tooltip />
      <el-table-column :label="props.t('phoneResolution')" width="130">
        <template #default="{ row }">{{ row.screenWidth && row.screenHeight ? `${row.screenWidth} × ${row.screenHeight}` : '—' }}</template>
      </el-table-column>
      <el-table-column :label="props.t('resolution')" min-width="285">
        <template #default="{ row }">
          <el-form @submit.prevent="props.applyResolution(row)">
            <div class="resolution-editor">
              <el-input-number v-model="props.resolutionDraft(row).width" :min="240" :max="7680" controls-position="right" :aria-label="`${props.t('resolution')} ${props.t('width')}`" :disabled="row.state !== 'device' || props.restoringDefaults" />
              <span>×</span>
              <el-input-number v-model="props.resolutionDraft(row).height" :min="240" :max="7680" controls-position="right" :aria-label="`${props.t('resolution')} ${props.t('height')}`" :disabled="row.state !== 'device' || props.restoringDefaults" />
              <el-button type="primary" native-type="submit" :disabled="row.state !== 'device' || props.restoringDefaults">{{ props.t('apply') }}</el-button>
            </div>
          </el-form>
        </template>
      </el-table-column>
    </el-table>
  </el-card>
</template>
