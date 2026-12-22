<script setup lang="ts">
const { path } = useRoute()
const { app } = useRuntimeConfig()
const { copied, copy } = useCopy()

const copyPage = async () => {
  await copy(await $fetch<string>(`/raw${path}.md`, { baseURL: app.baseURL }))
}
</script>

<template>
  <UButton
    :label="copied ? 'Copied' : 'Copy page'"
    :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
    size="sm"
    color="neutral"
    variant="outline"
    @click="copyPage"
  />
</template>
