<script setup>
import { computed } from 'vue';
import App from './App.vue';
import Preview from './pages/preview/Preview.vue';

const isPreview = computed(() => new URLSearchParams(window.location.search).has('serial'));
</script>

<template>
  <Preview v-if="isPreview" />
  <App v-else />
</template>
