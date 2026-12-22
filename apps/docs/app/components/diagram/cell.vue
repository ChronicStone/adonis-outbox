<script setup lang="ts">
const props = defineProps<{
  /** "x y width height" */
  box: string
  /**
   * `light` holds the task, `graphite` is there, `well` is a place where nothing is, and `stall` is
   * a time when nobody knows.
   */
  tone: 'graphite' | 'light' | 'stall' | 'well'
  /** Small, over the title. */
  label?: string
  title?: string
  /** Engraved at the right end. */
  state?: string
  center?: boolean
  /** The title is a name from the code. */
  code?: boolean
  large?: boolean
  radius?: number
  /** How many dovetails lock it into the cell above. */
  tails?: number
  /** Another cell locks into this one from below. */
  locked?: boolean
}>()

const PADDING = 15
const TAIL = 15

const area = computed(() => {
  const [x = 0, y = 0, width = 0, height = 0] = props.box.split(' ').map(Number)

  return { height, width, x, y }
})

const outline = computed(() => {
  const { height, width, x, y } = area.value
  const radius = props.radius ?? 9
  const count = props.tails ?? 0
  const [right, bottom] = [x + width, y + height]
  // The corners of a joint are square: the two cells are one piece.
  const [over, under] = [count ? 1.5 : radius, props.locked ? 1.5 : radius]

  // Each one is wider at its end than at its root, as in the brand mark.
  const tails = Array.from({ length: count }, (_, index) => {
    const root = x + (width * (index + 0.5)) / count - 17

    return `H${root}l-7-${TAIL - 2.5}q-1.200-2.500 1.400-2.500h45.200q2.600 0 1.400 2.500l-7 ${TAIL - 2.5}`
  }).join('')

  return [
    `M${x + over} ${y}${tails}H${right - over}`,
    `Q${right} ${y} ${right} ${y + over}V${bottom - under}`,
    `Q${right} ${bottom} ${right - under} ${bottom}H${x + under}`,
    `Q${x} ${bottom} ${x} ${bottom - under}V${y + over}`,
    `Q${x} ${y} ${x + over} ${y}z`,
  ].join('')
})

const textX = computed(() => {
  const { width, x } = area.value

  return props.center ? x + width / 2 : x + PADDING
})

const lines = computed(() => {
  const { height, y } = area.value
  const middle = y + height / 2 - (props.locked ? 6 : 0)
  const [above, below] = props.large ? [-11, 14] : [-6, 13]

  return { label: middle + above, title: props.label ? middle + below : middle + 5 }
})
</script>

<template>
  <g class="cell" :class="[tone, { center, large }]">
    <path class="body" :d="outline" />
    <DiagramHatch v-if="tone === 'stall'" :box="box" />
    <text v-if="label" class="label" :x="textX" :y="lines.label">{{ label }}</text>
    <text v-if="title" :class="code ? 'mono code' : 'name'" :x="textX" :y="lines.title">
      {{ title }}
    </text>
    <text v-if="state" class="state end" :x="area.x + area.width - PADDING" :y="lines.title">
      {{ state }}
    </text>
  </g>
</template>

<style>
.doc-diagram .cell {
  .label {
    font-size: 12.5px;
    fill: #b2b2b2;
  }

  .code {
    font-size: 12.5px;
    fill: #f2f2f2;
  }

  .state {
    fill: #b2b2b2;
  }

  &.large .name {
    font-size: 21px;
    letter-spacing: -0.035em;
  }

  &.center :is(.name, .code, .label) {
    text-anchor: middle;
  }

  &.light {
    .body {
      fill: url('#diagram-light');
      filter: url('#diagram-lift');
    }

    :is(.name, .code) {
      fill: #111;
    }

    :is(.label, .state) {
      fill: #5e5e5e;
    }
  }

  &.graphite .body {
    fill: url('#diagram-graphite');
    stroke: url('#diagram-graphite-edge');
    filter: url('#diagram-lift');
  }

  &.well {
    .body {
      fill: #0f0f0f;
      stroke: url('#diagram-well-edge');
    }

    :is(.name, .code, .label, .state) {
      fill: #8a8a8a;
    }

    .name {
      font-weight: 400;
    }
  }

  &.stall {
    .body {
      fill: #272727;
      stroke: url('#diagram-graphite-edge');
    }

    /* The hatching stops short of the letters. */
    text {
      stroke: #272727;
      stroke-width: 10px;
      stroke-linejoin: round;
      paint-order: stroke;
    }
  }
}
</style>
