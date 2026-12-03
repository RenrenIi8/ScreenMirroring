<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import en from 'element-plus/es/locale/lang/en';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { Close, Connection, CopyDocument, DataBoard, FullScreen, Help, Minus } from '@element-plus/icons-vue';
import { api, isWifiDevice } from './services/api';
import CustomScrollbar from './components/common/CustomScrollbar.vue';
import SidebarMenu from './components/navigation/SidebarMenu.vue';
import DeviceManagement from './pages/device-management/DeviceManagement.vue';
import Settings from './pages/settings/Settings.vue';
import { translate } from './config/locales';
import { readMultiControlState, saveMultiControlState } from './services/multi-control';
const defaults = { fps: 30, bitRate: 24000000, maxSize: null };
const language = ref(localStorage.getItem('language') || 'zh');
const elementLocale = computed(() => language.value === 'en' ? en : zhCn);
const theme = ref(localStorage.getItem('theme') === 'light' ? 'light' : 'dark');
const page = ref('devices');
const viewMode = ref('list');
const devices = ref([]);
const prefs = reactive(JSON.parse(localStorage.getItem('devicePreferences') || '{}'));
const hasLegacyVisibilityPreference = Object.values(prefs).some((preference) => preference && typeof preference === 'object' && 'visible' in preference);
Object.values(prefs).forEach((preference) => {
  if (preference && typeof preference === 'object') delete preference.visible;
});
const hiddenDevices = new Set(JSON.parse(localStorage.getItem('hiddenDeviceSerials') || '[]'));
const history = reactive(JSON.parse(localStorage.getItem('wifiConnectionHistory') || '[]'));
const wifiOpen = ref(false);
const helpOpen = ref(false);
const wifiBusy = ref(false);
const wifiMode = ref('direct');
const pairedPending = ref(false);
const wifiError = ref('');
const wifiForm = reactive({ address: '', pairingAddress: '', pairingCode: '', connectAddress: '', usbSerial: '', port: '5555' });
const resolutionDrafts = reactive({});
const restoringDefaults = ref(false);
const multiControl = reactive(readMultiControlState());
const windowControls = window.screenMirror?.windowControls;
const windowMaximized = ref(false);
const openPreviewSerials = reactive(new Set());
const mainScroll = ref(null);
const sidebarScroll = ref(null);
const getMainScroll = () => mainScroll.value;
const getSidebarScroll = () => sidebarScroll.value;
let removeMaximizedListener;
let removeDeviceWindowStateListener;

const t = (key) => translate(language.value, key);
const localizedT = computed(() => {
  const currentLanguage = language.value;
  return (key) => translate(currentLanguage, key);
});
const onlineDevices = computed(() => devices.value.filter((device) => device.state === 'device'));
const defaultPref = () => ({ ...defaults, ...(prefs.__default__ || {}), maxSize: null });
const prefFor = (serial) => {
  const stored = prefs[serial] || {};
  const preference = { ...defaultPref(), ...stored };
  if (!stored.resolutionWidth || !stored.resolutionHeight) preference.maxSize = null;
  return preference;
};
const usbDevices = computed(() => devices.value.filter((device) => device.state === 'device' && !isWifiDevice(device)));

function resolutionDraft(device) {
  if (!resolutionDrafts[device.serial]) {
    const preference = prefFor(device.serial);
    resolutionDrafts[device.serial] = {
      width: preference.resolutionWidth || device.screenWidth || 1080,
      height: preference.resolutionHeight || device.screenHeight || 2400,
    };
  }
  return resolutionDrafts[device.serial];
}

function setTheme(value) { theme.value = value === 'light' ? 'light' : 'dark'; document.documentElement.dataset.theme = theme.value; localStorage.setItem('theme', theme.value); }
function setLanguage(value) {
  language.value = value === 'en' ? 'en' : 'zh';
  document.documentElement.lang = language.value === 'zh' ? 'zh-CN' : 'en';
  localStorage.setItem('language', language.value);
}
function savePrefs() { localStorage.setItem('devicePreferences', JSON.stringify(prefs)); }
if (hasLegacyVisibilityPreference) savePrefs();
function normalize(list) { return list.filter((device) => !device.mdnsAlias || !list.some((other) => other !== device && !other.mdnsAlias && other.state === device.state && other.model === device.model && other.product === device.product)); }

async function refreshDevices() {
  try {
    const listed = normalize(await api.listDevices()).filter((device) => !hiddenDevices.has(device.serial));
    devices.value = await Promise.all(listed.map(async (device) => {
      if (device.state !== 'device') return device;
      const old = devices.value.find((item) => item.serial === device.serial);
      let resolved = old?.screenWidth && old?.screenHeight
        ? { ...device, screenWidth: old.screenWidth, screenHeight: old.screenHeight, screenMaxSize: old.screenMaxSize }
        : device;
      if (!resolved.screenWidth || !resolved.screenHeight) {
        try {
          const size = await api.getScreenSize(device.serial);
          resolved = { ...resolved, screenWidth: size.width, screenHeight: size.height, screenMaxSize: size.maxSize };
        } catch { /* Device may disconnect while its physical resolution is queried. */ }
      }
      resolutionDraft(resolved);
      return resolved;
    }));
    devices.value.forEach((device) => resolutionDraft(device));
  } catch (error) { devices.value = []; ElMessage.error(error.message || t('requestFailed')); }
}

function applyDefault(patch) {
  if (restoringDefaults.value) return;
  prefs.__default__ = { ...defaultPref(), ...patch };
  for (const device of devices.value) prefs[device.serial] = { ...prefFor(device.serial), ...patch };
  savePrefs();
  ElMessage.success(t('saved'));
}

async function removeDevice(device) {
  try {
    await ElMessageBox.confirm(`${device.model} (${device.serial})`, t('remove'), {
      type: 'warning',
      confirmButtonText: t('confirm'),
      cancelButtonText: t('cancel'),
    });
  } catch { return; }
  hiddenDevices.add(device.serial);
  localStorage.setItem('hiddenDeviceSerials', JSON.stringify([...hiddenDevices]));
  devices.value = devices.value.filter((item) => item.serial !== device.serial);
  multiControl.serials = multiControl.serials.filter((serial) => serial !== device.serial);
  saveMultiControlState(multiControl);
  ElMessage.success(t('removed'));
  await refreshDevices();
}

function toggleMultiControl() {
  multiControl.enabled = !multiControl.enabled;
  saveMultiControlState(multiControl);
  ElMessage.success(t(multiControl.enabled ? 'multiControlEnabled' : 'multiControlDisabled'));
}

function toggleMultiControlDevice({ serial, checked }) {
  const selected = new Set(multiControl.serials);
  if (checked) selected.add(serial);
  else selected.delete(serial);
  multiControl.serials = [...selected];
  saveMultiControlState(multiControl);
}

async function restoreDefaults() {
  if (restoringDefaults.value) return;
  restoringDefaults.value = true;
  try {
    const resolutions = await Promise.all(onlineDevices.value.map(async (device) => {
      const size = await api.getScreenSize(device.serial);
      const result = await api.setResolution({ serial: device.serial, width: size.width, height: size.height });
      return { device, result };
    }));
    // Clear only resolution overrides; preserve frame rate, quality, and other preferences.
    for (const serial of new Set([...Object.keys(prefs), ...devices.value.map((device) => device.serial)])) {
      prefs[serial] = { ...prefs[serial], maxSize: null };
      delete prefs[serial].resolutionWidth;
      delete prefs[serial].resolutionHeight;
    }
    for (const serial of Object.keys(resolutionDrafts)) delete resolutionDrafts[serial];
    for (const { device, result } of resolutions) {
      const { width, height, maxSize } = result;
      resolutionDrafts[device.serial] = { width, height };
      prefs[device.serial] = {
        ...prefFor(device.serial),
        maxSize,
        resolutionWidth: width,
        resolutionHeight: height,
      };
      device.screenWidth = width;
      device.screenHeight = height;
      device.screenMaxSize = maxSize;
    }
    savePrefs();
    ElMessage.success(t('defaultsRestored'));
  } catch (error) { ElMessage.error(error.message || t('requestFailed')); }
  finally { restoringDefaults.value = false; }
}

async function applyResolution(device) {
  if (restoringDefaults.value) return;
  try {
    const draft = resolutionDraft(device);
    const width = Number(draft.width); const height = Number(draft.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 240 || height < 240) throw new Error(t('invalidResolution'));
    const result = await api.setResolution({ serial: device.serial, width, height });
    prefs[device.serial] = { ...prefFor(device.serial), maxSize: result.maxSize, resolutionWidth: width, resolutionHeight: height };
    savePrefs();
    ElMessage.success(t('saved'));
  } catch (error) { ElMessage.error(error.message); }
}

function saveHistory(address) { if (!address) return; const index = history.indexOf(address); if (index >= 0) history.splice(index, 1); history.unshift(address); history.splice(12); localStorage.setItem('wifiConnectionHistory', JSON.stringify(history)); }
async function submitWifi() {
  wifiBusy.value = true; wifiError.value = '';
  try {
    let result;
    if (wifiMode.value === 'direct') result = await api.connectWifi(wifiForm.address);
    else if (wifiMode.value === 'usb') result = await api.enableWifi({ serial: wifiForm.usbSerial, port: wifiForm.port });
    else if (pairedPending.value) { if (!wifiForm.connectAddress.trim()) throw new Error(t('pairNeedsConnect')); result = { connected: await api.connectWifi(wifiForm.connectAddress) }; }
    else result = await api.pairWifi({ pairingAddress: wifiForm.pairingAddress, pairingCode: wifiForm.pairingCode, connectAddress: wifiForm.connectAddress });
    if (wifiMode.value === 'pair' && !result?.connected) { pairedPending.value = true; throw new Error(t('pairNeedsConnect')); }
    const address = result?.connected?.address || result?.address;
    if (address) { saveHistory(address); hiddenDevices.delete(address); localStorage.setItem('hiddenDeviceSerials', JSON.stringify([...hiddenDevices])); }
    wifiOpen.value = false; pairedPending.value = false; ElMessage.success(result?.connected?.message || result?.message || t('saved')); await refreshDevices();
  } catch (error) { wifiError.value = error.message; } finally { wifiBusy.value = false; }
}

function openDevice(serial) { Promise.resolve(api.openDeviceWindow(serial)).catch((error) => ElMessage.error(error.message)); }
function changeView(mode) { viewMode.value = mode; }
function minimizeWindow() { windowControls?.minimize(); }
async function toggleMaximize() {
  if (windowControls) windowMaximized.value = await windowControls.toggleMaximize();
}
function closeWindow() { windowControls?.close(); }

onMounted(async () => {
  setTheme(theme.value);
  setLanguage(language.value);
  if (windowControls) {
    windowMaximized.value = await windowControls.isMaximized();
    removeMaximizedListener = windowControls.onMaximizedChange((value) => { windowMaximized.value = value; });
  }
  removeDeviceWindowStateListener = window.screenMirror?.onDeviceWindowState?.(({ serial, open }) => {
    if (!serial) return;
    if (open) openPreviewSerials.add(serial);
    else openPreviewSerials.delete(serial);
  });
  const openWindows = await window.screenMirror?.getOpenDeviceWindows?.() || [];
  openWindows.forEach((serial) => openPreviewSerials.add(serial));
  await refreshDevices();
});
onBeforeUnmount(() => {
  removeMaximizedListener?.();
  removeDeviceWindowStateListener?.();
});
</script>
<template>
  <el-config-provider :locale="elementLocale">

   <!-- 侧边菜单 -->
  <el-container class="app-shell">
    <el-header class="topbar">
      <div class="brand">
        <div class="brand-mark"><el-icon>
            <DataBoard />
          </el-icon></div>
        <div><strong>ScreenDock</strong><span>{{ t('brand') }}</span></div>
      </div>
      <div class="top-actions"><el-tag type="success" effect="dark"><el-icon>
            <Connection />
          </el-icon>{{ t('ready') }}</el-tag>
          <el-avatar>S</el-avatar>
          <div v-if="windowControls" class="window-controls" @mousedown.stop>
          <el-tooltip :content="t('minimizeWindow')">
            <el-button text :aria-label="t('minimizeWindow')" @click="minimizeWindow">
            <el-icon><Minus /></el-icon>
            </el-button>
          </el-tooltip>
          <el-tooltip :content="windowMaximized ? t('restoreWindow') : t('maximizeWindow')"><el-button text :aria-label="windowMaximized ? t('restoreWindow') : t('maximizeWindow')" @click="toggleMaximize"><el-icon><component :is="windowMaximized ? CopyDocument : FullScreen" /></el-icon></el-button></el-tooltip>
          <el-tooltip :content="t('closeWindow')"><el-button text class="window-close" :aria-label="t('closeWindow')" @click="closeWindow"><el-icon><Close /></el-icon></el-button></el-tooltip>
        </div></div>
    </el-header>
    <el-container class="workspace">
      <el-aside class="sidebar">
        <div class="sidebar-scroll-viewport">
          <div ref="sidebarScroll" class="sidebar-scroll"><SidebarMenu :page="page" :t="t" @select="(value) => page = value" /></div>
          <CustomScrollbar :target="getSidebarScroll" />
        </div>
        <!-- 侧边菜单底部-->
        <div class="sidebar-bottom">
          <el-button text @click="helpOpen = true">
            <el-icon><Help /></el-icon>
            {{ t('connectionHelp') }}
          </el-button>
          <small>ScreenDock · Vue 3 · Element Plus</small>
        </div>
      </el-aside>
      <el-main class="content">
        <div class="content-viewport">
        <div ref="mainScroll" class="content-scroll">
        <DeviceManagement v-if="page === 'devices'" :devices="devices" :view-mode="viewMode" :t="localizedT" :preference-for="prefFor" :refresh-devices="refreshDevices" :open-device="openDevice" :remove-device="removeDevice" :open-preview-serials="openPreviewSerials" :multi-control-enabled="multiControl.enabled" :multi-control-serials="multiControl.serials" @add-wifi="wifiOpen = true" @change-view="changeView" @toggle-multi-control="toggleMultiControl" @toggle-multi-device="toggleMultiControlDevice" />
        <Settings v-else :devices="devices" :theme="theme" :language="language" :t="localizedT" :default-pref="defaultPref" :resolution-draft="resolutionDraft" :set-theme="setTheme" :set-language="setLanguage" :apply-default="applyDefault" :restore-defaults="restoreDefaults" :restoring-defaults="restoringDefaults" :apply-resolution="applyResolution" />
        </div>
        <CustomScrollbar :target="getMainScroll" />
        </div>
      </el-main>
    </el-container>
  </el-container>

  <el-dialog v-model="helpOpen" :title="t('adbHelpTitle')" width="min(520px, 90vw)" destroy-on-close>
    <el-scrollbar max-height="calc(100dvh - 180px)"><p>{{ t('adbHelpMessage') }}</p></el-scrollbar>
    <template #footer>
      <el-button type="primary" @click="helpOpen = false">{{ t('confirm') }}</el-button>
    </template>
  </el-dialog>

  <el-dialog v-model="wifiOpen" :title="t('wifiTitle')" width="min(520px, 90vw)" destroy-on-close
    @closed="wifiError = ''; pairedPending = false">
    <el-scrollbar max-height="calc(100dvh - 180px)">
    <el-form label-position="top" @submit.prevent="submitWifi"><el-form-item :label="t('connectionMode')"><el-select
          v-model="wifiMode"><el-option value="direct" :label="t('direct')" /><el-option value="usb"
            :label="t('usbWifi')" /><el-option value="pair" :label="t('pair')" /></el-select></el-form-item><template
        v-if="wifiMode === 'direct'"><el-form-item :label="t('address')"><el-input v-model="wifiForm.address"
            placeholder="192.168.1.20:5555" /></el-form-item><el-form-item :label="t('history')"><el-select
            v-model="wifiForm.address"><el-option value="" :label="t('noHistory')" /> <el-option v-for="item in history"
              :key="item" :value="item" :label="item" /></el-select></el-form-item></template><template
        v-else-if="wifiMode === 'usb'"><el-form-item :label="t('usb')"><el-select
            v-model="wifiForm.usbSerial"><el-option v-for="device in usbDevices" :key="device.serial"
              :value="device.serial" :label="`${device.model} · ${device.serial}`" /><el-option
              v-if="!usbDevices.length" value="" :label="t('noUsb')" /></el-select></el-form-item><el-form-item
          :label="t('port')"><el-input v-model="wifiForm.port" /></el-form-item></template><template
        v-else><el-form-item :label="t('pairingAddress')"><el-input v-model="wifiForm.pairingAddress"
            placeholder="192.168.1.20:37099" /></el-form-item><el-form-item :label="t('pairingCode')"><el-input
            v-model="wifiForm.pairingCode" placeholder="123456" /></el-form-item><el-form-item
          :label="t('connectAddress')"><el-input v-model="wifiForm.connectAddress"
            placeholder="192.168.1.20:42531" /></el-form-item><el-alert :title="t('pairHint')" type="info"
          :closable="false" /></template><el-alert v-if="wifiError" :title="wifiError" type="error" :closable="false"
        class="dialog-error" />
    </el-form>
    </el-scrollbar>
    <template #footer>
      <el-button @click="wifiOpen = false">{{ t('cancel') }}</el-button>
      <el-button type="primary" :loading="wifiBusy" @click="submitWifi">{{ t('connect') }}</el-button>
    </template>
  </el-dialog>
  </el-config-provider>
</template>
