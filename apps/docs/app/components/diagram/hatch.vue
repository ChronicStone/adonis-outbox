<script setup lang="ts">
const { box, gap = 7 } = defineProps<{
  /** "x y width height" */
  box: string
  /** Between two lines. */
  gap?: number
}>()

/** The lines lean 55 degrees, as on the landing page. */
const LEAN = 0.7

// Drawn line by line: a pattern needs an id, and one in a hidden drawing would paint nothing.
const lines = computed(() => {
  const [x = 0, y = 0, width = 0, height = 0] = box.split(' ').map(Number)
  const reach = height * LEAN
  const count = Math.ceil((width + reach) / gap)

  return Array.from({ length: count }, (_, index) => {
    const start = index * gap - reach + gap / 2
    const from = Math.max(0, -start / reach)
    const to = Math.min(1, (width - start) / reach)

    const at = (part: number) =>
      `${(x + start + part * reach).toFixed(2)} ${(y + height * (1 - part)).toFixed(2)}`

    return from < to ? `M${at(from)}L${at(to)}` : ''
  }).join('')
})
</script>

<template>
  <path class="hatch" :d="lines" />
</template>

<style>
.doc-diagram .hatch {
  fill: none;
  stroke: rgba(255, 255, 255, 0.36);
}
</style>
