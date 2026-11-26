<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps({ target: { type: [Object, Function], default: null } });
const metrics = ref({ top: 0, scrollHeight: 1, clientHeight: 1 });
const visible = computed(() => metrics.value.scrollHeight > metrics.value.clientHeight + 1);
const thumbStyle = computed(() => {
  const size = Math.min(100, metrics.value.clientHeight / metrics.value.scrollHeight * 100);
  const travel = Math.max(0, 100 - size);
  const position = metrics.value.top / Math.max(1, metrics.value.scrollHeight - metrics.value.clientHeight) * travel;
  return { height: `${size}%`, top: `${position}%` };
});
let observer;
let mutationObserver;
let dragging;
let boundElement;

function update() {
  const element = resolveTarget(props.target);
  if (!element) return;
  metrics.value = { top: element.scrollTop, scrollHeight: Math.max(1, element.scrollHeight), clientHeight: Math.max(1, element.clientHeight) };
}
function onScroll() { update(); }
function trackClick(event) {
  const element = resolveTarget(props.target);
  if (event.target !== event.currentTarget || !element) return;
  const rect = event.currentTarget.getBoundingClientRect();
  const thumbSize = rect.height * metrics.value.clientHeight / metrics.value.scrollHeight;
  const point = Math.max(0, Math.min(rect.height - thumbSize, event.clientY - rect.top - thumbSize / 2));
  element.scrollTop = point / Math.max(1, rect.height - thumbSize) * (metrics.value.scrollHeight - metrics.value.clientHeight);
  update();
}
function startDrag(event) {
  event.preventDefault();
  const element = resolveTarget(props.target);
  if (!element) return;
  const rect = event.currentTarget.parentElement.getBoundingClientRect();
  const thumbSize = rect.height * metrics.value.clientHeight / metrics.value.scrollHeight;
  dragging = { start: event.clientY, initial: element.scrollTop, travel: Math.max(1, rect.height - thumbSize), range: Math.max(0, metrics.value.scrollHeight - metrics.value.clientHeight) };
  window.addEventListener('pointermove', moveDrag);
  window.addEventListener('pointerup', stopDrag, { once: true });
}
function moveDrag(event) {
  const element = resolveTarget(props.target);
  if (!dragging || !element) return;
  element.scrollTop = dragging.initial + (event.clientY - dragging.start) / dragging.travel * dragging.range;
  update();
}
function stopDrag() {
  dragging = undefined;
  window.removeEventListener('pointermove', moveDrag);
}
function bindTarget(element) {
  observer?.disconnect();
  mutationObserver?.disconnect();
  element = resolveTarget(element);
  if (boundElement && boundElement !== element) boundElement.removeEventListener('scroll', onScroll);
  if (!element) return;
  if (boundElement !== element) element.addEventListener('scroll', onScroll, { passive: true });
  boundElement = element;
  observer = new ResizeObserver(update);
  observer.observe(element);
  mutationObserver = new MutationObserver(update);
  mutationObserver.observe(element, { childList: true, subtree: true, characterData: true, attributes: true });
  update();
}
function resolveTarget(target) {
  const value = typeof target === 'function' ? target() : target;
  return value?.$el || value || null;
}
function unbindTarget(element) {
  const target = resolveTarget(element);
  target?.removeEventListener('scroll', onScroll);
  if (boundElement === target) boundElement = null;
}
watch(() => resolveTarget(props.target), (element, previous) => {
  if (element === previous) return;
  unbindTarget(previous);
  bindTarget(element);
}, { immediate: true });
onMounted(() => {
  bindTarget(props.target);
  requestAnimationFrame(() => bindTarget(props.target));
});
onBeforeUnmount(() => { unbindTarget(props.target); observer?.disconnect(); mutationObserver?.disconnect(); window.removeEventListener('pointermove', moveDrag); });
</script>

<template>
  <div v-if="visible" class="custom-scrollbar custom-scrollbar-y" @pointerdown="trackClick">
    <div class="custom-scrollbar-thumb" :style="thumbStyle" @pointerdown.stop="startDrag" />
  </div>
</template>
