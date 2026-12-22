<script setup lang="ts">
/** The frame of a transaction, with how it ends. Its rows go in it. */
const props = defineProps<{
  /** "x y width height" */
  box: string
  end: string
}>()

const LETTER = 7.2
const NAME = 'POSTGRES · TX'

const area = computed(() => {
  const [x = 0, y = 0, width = 0, height = 0] = props.box.split(' ').map(Number)

  return { height, width, x, y }
})

const rule = computed(() => {
  const { width, x, y } = area.value
  const from = x + 16 + NAME.length * LETTER + 14
  const to = x + width - 16 - props.end.length * LETTER - 14

  return `M${from} ${y + 19.5}H${to}`
})
</script>

<template>
  <rect
    class="group"
    rx="10"
    :x="area.x + 0.5"
    :y="area.y + 0.5"
    :width="area.width - 1"
    :height="area.height - 1"
  />
  <text class="mono quiet" :x="area.x + 16" :y="area.y + 23">{{ NAME }}</text>
  <path class="measure" :d="rule" />
  <text class="mono bright end" :x="area.x + area.width - 16" :y="area.y + 23">{{ end }}</text>
</template>
