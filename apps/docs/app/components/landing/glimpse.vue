<script setup lang="ts">
import type { SnippetName } from '../../../highlight/snippets'
import { snippets } from '#build/snippets.mjs'

const props = defineProps<{
  name: SnippetName
  /** The lines to spotlight, from 1. None lights them all. */
  lit?: readonly number[]
}>()

const lines = computed(() => {
  let number = 0

  // Line numbers count the lines that hold code.
  return snippets[props.name].lines.map((html, index) => {
    number += html ? 1 : 0

    return { html, index, number: html ? number : 0 }
  })
})
</script>

<template>
  <!-- eslint-disable vue/no-v-html -->
  <pre class="glimpse" tabindex="0" :class="{ focused: lit?.length }"><code><template
    v-for="line in lines"
    :key="line.index"
  ><span v-if="line.html" class="l" :class="{ lit: lit?.includes(line.number) }" v-html="line.html" /><span
    v-else
    class="gap"
  /></template></code></pre>
</template>

<style scoped>
.glimpse {
  overflow-x: auto;
  scrollbar-width: none;
  font: 400 13.5px/22px var(--font-mono);
  font-variant-ligatures: none;
  outline-offset: -3px;
}

code {
  display: block;
  width: max-content;
  font: inherit;
}

.l {
  display: block;
  white-space: pre;
  transition: opacity 0.35s var(--ease);
}

.gap {
  display: block;
  height: 22px;
}

.focused .l:not(.lit) {
  opacity: 0.34;
}

.glimpse :deep(.tx) {
  color: #fff !important;
  text-decoration: underline;
  text-decoration-color: rgba(255, 255, 255, 0.38);
  text-decoration-thickness: 1px;
  text-underline-offset: 4px;
}

@media (max-width: 520px) {
  .glimpse {
    font-size: 12.5px;
    line-height: 20px;
    -webkit-mask: linear-gradient(90deg, #000 88%, transparent);
    mask: linear-gradient(90deg, #000 88%, transparent);
  }

  code {
    padding-right: 44px;
  }
}
</style>
