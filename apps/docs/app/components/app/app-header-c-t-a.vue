<script setup lang="ts">
const { path } = toRefs(useRoute())
const onChangelog = computed(() => path.value.startsWith('/changelog'))
</script>

<template>
  <!-- Under 640px, the menu and the footer have them. -->
  <nav class="links" aria-label="Main">
    <NuxtLink to="/getting-started/introduction" :class="{ on: !onChangelog }">Docs</NuxtLink>
    <NuxtLink to="/changelog" :class="{ on: onChangelog }">Changelog</NuxtLink>
  </nav>
</template>

<style scoped>
.links {
  display: flex;
  gap: 24px;
  margin-right: 14px;
  font-size: 14px;
  line-height: 24px;
}

a {
  color: var(--quiet);
  transition: color 0.2s;
}

a:hover,
.on {
  color: var(--text);
}

@media (max-width: 639px) {
  .links {
    display: none;
  }
}
</style>
