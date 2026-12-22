<script setup lang="ts">
const COMMAND = 'node ace add adonis-outbox'
const { copied, copy } = useCopy()
</script>

<template>
  <button class="command" type="button" :aria-label="`Copy: ${COMMAND}`" @click="copy(COMMAND)">
    <code>{{ COMMAND }}</code>
    <LandingCopyIcon :done="copied" />
    <span class="sr-only" role="status">{{ copied ? 'Copied' : '' }}</span>
  </button>
</template>

<style scoped>
.command {
  display: inline-flex;
  align-items: center;
  gap: 16px;
  height: 46px;
  padding: 0 15px 0 17px;
  border: 1px solid var(--hair-2);
  border-radius: 8px;
  background: rgba(18, 18, 18, 0.6);
  color: #cfcfcf;
  font-size: 14px;
  line-height: 1;
  white-space: nowrap;
  transition: border-color 0.2s;
}

.command:hover {
  border-color: rgba(255, 255, 255, 0.3);
}

@media (max-width: 520px) {
  .command {
    flex: 1;
    justify-content: space-between;
    gap: 8px;
    padding: 0 13px;
    font-size: 13px;
  }
}
</style>
