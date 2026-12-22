<script setup lang="ts">
const props = defineProps<{
  /** The corners it goes through, as "x,y x,y". It points at the last one. */
  path: string
  dashed?: boolean
  /** Joins without pointing at anything. */
  blunt?: boolean
}>()

const BEND = 7
const HEAD = 7

type Point = readonly [number, number]

const points = computed(() =>
  props.path.split(' ').map((pair): Point => {
    const [x = 0, y = 0] = pair.split(',').map(Number)

    return [x, y]
  }),
)

/** The point at a distance from one corner, on the way to another. */
const toward = ([x, y]: Point, [toX, toY]: Point, distance: number): Point => {
  const length = Math.hypot(toX - x, toY - y) || 1

  return [x + ((toX - x) * distance) / length, y + ((toY - y) * distance) / length]
}

const line = computed(() =>
  points.value
    .map((point, index, all) => {
      const before = all[index - 1]
      const after = all[index + 1]

      if (!before) {
        return `M${point.join(' ')}`
      }

      if (!after) {
        return `L${(props.blunt ? point : toward(point, before, HEAD - 1)).join(' ')}`
      }

      const [enter, leave] = [toward(point, before, BEND), toward(point, after, BEND)]

      return `L${enter.join(' ')}Q${point.join(' ')} ${leave.join(' ')}`
    })
    .join(''),
)

const head = computed(() => {
  const [end, before] = points.value.toReversed()

  if (!end || !before || props.blunt) {
    return ''
  }

  const [x, y] = toward(end, before, HEAD)
  // A quarter turn from the way it points.
  const [acrossX, acrossY] = [(end[1] - y) / 2, (x - end[0]) / 2]

  return `M${end.join(' ')}L${x + acrossX} ${y + acrossY}L${x - acrossX} ${y - acrossY}z`
})
</script>

<template>
  <g class="wire" :class="{ dashed }">
    <path class="line" :d="line" />
    <path v-if="head" class="head" :d="head" />
  </g>
</template>

<style>
.doc-diagram .wire {
  .line {
    fill: none;
    stroke: #7a7a7a;
  }

  &.dashed .line {
    stroke-dasharray: 3 3;
  }

  .head {
    fill: #b4b4b4;
  }
}
</style>
