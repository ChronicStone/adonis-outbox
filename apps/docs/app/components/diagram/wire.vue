<script setup lang="ts">
const props = defineProps<{
  /** The corners it goes through, as "x,y x,y". It points at the last one. */
  path: string
  /** The way that matters. */
  lit?: boolean
  /** The way an operator takes, or the one nothing took. */
  faint?: boolean
  /** Bends once between its two points, leaving and arriving along this axis. */
  curve?: 'x' | 'y'
  /** How wide its corners turn. */
  bend?: number
  /** How it ends. An arrow, unless told otherwise. */
  tip?: 'dot' | 'none'
}>()

const BEND = 12
const HEAD = 4.5

/** A curve ends straight, so that its arrow does. */
const LANDING = 6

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
  const reach = Math.min(distance, length / 2)

  return [x + ((toX - x) * reach) / length, y + ((toY - y) * reach) / length]
}

const last = computed((): Point => points.value.at(-1) ?? [0, 0])

const line = computed(() => {
  const [first] = points.value

  if (props.curve && first) {
    const [[x, y], [toX, toY]] = [first, last.value]
    const [middleX, middleY] = [(x + toX) / 2, (y + toY) / 2]

    return props.curve === 'x'
      ? `M${x} ${y}C${middleX} ${y} ${middleX - LANDING} ${toY} ${toX - LANDING} ${toY}H${toX}`
      : `M${x} ${y}C${x} ${middleY} ${toX} ${middleY - LANDING} ${toX} ${toY - LANDING}V${toY}`
  }

  return points.value
    .map((point, index, all) => {
      const [before, after] = [all[index - 1], all[index + 1]]

      if (!before) {
        return `M${point.join(' ')}`
      }

      if (!after) {
        return `L${point.join(' ')}`
      }

      const bend = props.bend ?? BEND
      const [enter, leave] = [toward(point, before, bend), toward(point, after, bend)]

      return `L${enter.join(' ')}Q${point.join(' ')} ${leave.join(' ')}`
    })
    .join('')
})

const head = computed(() => {
  const [end, before] = points.value.toReversed()

  if (!end || !before || props.tip) {
    return ''
  }

  const [x, y] = end

  const alongX = props.curve
    ? props.curve === 'x'
    : Math.abs(x - before[0]) > Math.abs(y - before[1])

  const back = HEAD * (alongX ? Math.sign(before[0] - x) : Math.sign(before[1] - y))

  return alongX
    ? `M${x + back} ${y - HEAD}L${x} ${y}L${x + back} ${y + HEAD}`
    : `M${x - HEAD} ${y + back}L${x} ${y}L${x + HEAD} ${y + back}`
})
</script>

<template>
  <g class="wire" :class="{ faint, lit }">
    <path v-if="lit" class="glow" :d="line" />
    <path class="line" :d="line" />
    <path v-if="head" class="head" :d="head" />
    <circle v-if="tip === 'dot'" class="dot" :cx="last[0]" :cy="last[1]" r="2.500" />
  </g>
</template>

<style>
.doc-diagram .wire {
  .line,
  .head {
    fill: none;
    stroke: #747474;
    stroke-width: 1.25;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .dot {
    fill: #a8a8a8;
  }

  &.faint .line {
    stroke: #5e5e5e;
    stroke-dasharray: 0.1 4.5;
    stroke-width: 1.6;
  }

  &.lit {
    :is(.line, .head) {
      stroke: #fff;
    }

    .dot {
      fill: #fff;
    }
  }
}
</style>
