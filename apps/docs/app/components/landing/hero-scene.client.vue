<script setup lang="ts">
import type { Hero } from '../../scene/stage'
import { mountHero } from '../../scene/stage'

const { copy } = defineProps<{
  /** The text the sculpture sits beside. */
  copy: Element | null
}>()

const canvas = useTemplateRef('canvas')
const missing = ref(false)
let hero: Hero | undefined
let gone = false

onMounted(async () => {
  // The sculpture draws its own type, so it waits for the fonts.
  await Promise.allSettled(
    ['500 50px "Host Grotesk"', '500 50px "Geist Mono"'].map((font) => document.fonts.load(font)),
  )

  if (gone || !canvas.value || !copy) {
    return
  }

  try {
    hero = mountHero(canvas.value, copy)
  } catch (error) {
    console.warn('The sculpture needs WebGL.', error)
    missing.value = true
  }
})

onBeforeUnmount(() => {
  gone = true
  hero?.dispose()
})
</script>

<template>
  <canvas
    v-show="!missing"
    ref="canvas"
    role="img"
    aria-label="A Postgres transaction holding two interlocked rows, an invoice and its outbox task. When it commits, a notification travels to a worker, which runs the task."
  />
</template>

<style scoped>
canvas {
  display: block;
  width: 100%;
  height: 100%;
  animation: fade 1.4s 0.1s both;
}

@keyframes fade {
  from {
    opacity: 0;
  }
}
</style>
