<script setup lang="ts">
defineProps<{ code: string }>()

const { copied, copy } = useCopy()
</script>

<template>
  <button class="copy-code" type="button" aria-label="Copy code" @click="copy(code)">
    <LandingCopyIcon :done="copied" />
    <span class="sr-only" role="status">{{ copied ? 'Copied' : '' }}</span>
  </button>
</template>

<style scoped>
.copy-code {
  width: 32px;
  height: 32px;
  margin-right: -8px;
  display: grid;
  place-items: center;
}
</style>
