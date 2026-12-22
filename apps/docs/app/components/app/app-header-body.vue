<script setup lang="ts">
import DocusHeaderBody from 'docus/app/components/app/AppHeaderBody.vue'
</script>

<template>
  <DocusHeaderBody />
  <NuxtLink class="changelog" to="/changelog">Changelog</NuxtLink>
</template>

<style scoped>
.changelog {
  display: block;
  margin-top: 20px;
  padding-top: 18px;
  border-top: 1px solid var(--hair);
  font-size: 14px;
  font-weight: 600;
  line-height: 24px;
  color: var(--text);
}
</style>
