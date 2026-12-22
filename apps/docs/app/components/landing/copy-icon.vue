<script setup lang="ts">
defineProps<{ done: boolean }>()
</script>

<template>
  <svg class="copy-icon" :class="{ done }" viewBox="0 0 16 16" aria-hidden="true">
    <path
      class="sheets"
      d="M5.5 5.500V3.800c0-.7.6-1.300 1.300-1.300h5.400c.7 0 1.300.6 1.300 1.300v5.400c0 .7-.6 1.300-1.300 1.300h-1.700M3.800 5.500h5.400c.7 0 1.300.6 1.300 1.300v5.400c0 .7-.6 1.300-1.300 1.300H3.800c-.7 0-1.300-.6-1.300-1.300V6.800c0-.7.6-1.300 1.300-1.300z"
    />
    <path class="tick" d="M3 8.500 6.500 12 13 4.500" />
  </svg>
</template>

<style scoped>
.copy-icon {
  width: 16px;
  height: 16px;
  flex: none;
  fill: none;
  stroke: var(--quiet);
  stroke-width: 1.25;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: stroke 0.2s;
}

path {
  transition:
    opacity 0.2s,
    stroke-dashoffset 0.35s var(--ease);
}

.tick {
  stroke: #fff;
  stroke-width: 1.5;
  stroke-dasharray: 16;
  stroke-dashoffset: 16;
  opacity: 0;
}

:is(button:hover, a:hover) .copy-icon {
  stroke: #cfcfcf;
}

.done .sheets {
  opacity: 0;
}

.done .tick {
  opacity: 1;
  stroke-dashoffset: 0;
}
</style>
