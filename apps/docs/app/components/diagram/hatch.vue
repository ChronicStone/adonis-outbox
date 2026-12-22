<script setup lang="ts">
const { box, gap = 6 } = defineProps<{
  /** "x y width height" */
  box: string
  /** Between two lines. */
  gap?: number
}>()

/** The lines lean 55 degrees, as on the landing page. */
const LEAN = 0.7

/** They end inside of the edge, which can be round. */
const INSET = 3

// Drawn line by line: a pattern needs an id, and one in a hidden drawing would paint nothing.
const lines = computed(() => {
  const [left = 0, top = 0, outerWidth = 0, outerHeight = 0] = box.split(' ').map(Number)
  const [x, y] = [left + INSET, top + INSET]
  const [width, height] = [outerWidth - 2 * INSET, outerHeight - 2 * INSET]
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
  stroke: rgba(255, 255, 255, 0.17);
  stroke-linecap: round;
}
</style>
