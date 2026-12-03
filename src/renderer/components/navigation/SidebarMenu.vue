<script setup>
import { DataBoard, Setting } from '@element-plus/icons-vue';

const props = defineProps({
  page: { type: String, required: true },
  t: { type: Function, required: true },
});
const emit = defineEmits(['select']);
</script>

<template>
  <div class="sidebar-heading"><span>{{ props.t('workspace') }}</span><h1>{{ props.t('devices') }}</h1></div>
  <el-menu :default-active="props.page" class="side-menu" @select="(value) => emit('select', value)">
    <el-menu-item index="devices"><el-icon><DataBoard /></el-icon><span>{{ props.t('management') }}</span></el-menu-item>
    <el-menu-item index="settings"><el-icon><Setting /></el-icon><span>{{ props.t('settings') }}</span></el-menu-item>
  </el-menu>
</template>
