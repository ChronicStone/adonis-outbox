<script setup lang="ts">
const props = defineProps<{
  /** "x y width height" */
  box: string
  /**
   * `solid` holds the task, `raised` is a row that exists, `plain` is outside of it, `empty` never
   * happens or waits, and `hatched` is a time when nobody knows.
   */
  tone: 'empty' | 'hatched' | 'plain' | 'raised' | 'solid'
  title?: string
  note?: string
  /** At the right end. */
  meta?: string
  center?: boolean
  /** The corners that are round. Rows that touch keep the others square. */
  round?: 'bottom' | 'left' | 'none' | 'right' | 'top'
  /** How many dovetails lock it into the cell above. */
  tails?: number
  /** The cell below is locked into this one: its text keeps clear of the dovetails. */
  locked?: boolean
  /** The sides an empty cell shares with another, as "left right". They have no line. */
  open?: string
}>()

const RADIUS = 7
const PADDING = 14

/** Geist Mono at 12px. */
const LETTER = 7.2

const area = computed(() => {
  const [x = 0, y = 0, width = 0, height = 0] = props.box.split(' ').map(Number)

  return { height, width, x, y }
})

const outline = computed(() => {
  const { height, width, x, y } = area.value
  // A stroke is drawn on the middle of its line.
  const inset = props.tone === 'solid' ? 0 : 0.5
  const [left, top, right, bottom] = [x + inset, y + inset, x + width - inset, y + height - inset]
  const { round } = props
  const corner = (...sides: string[]) => (!round || sides.includes(round) ? RADIUS : 0)
  const topLeft = corner('left', 'top')
  const topRight = corner('right', 'top')
  const bottomRight = corner('right', 'bottom')
  const bottomLeft = corner('left', 'bottom')
  const open = props.open?.split(' ') ?? []
  const side = (name: string, line: string, to: string) => (open.includes(name) ? `M${to}` : line)

  return [
    `M${left + topLeft} ${top}`,
    side('top', `H${right - topRight}`, `${right - topRight} ${top}`),
    `Q${right} ${top} ${right} ${top + topRight}`,
    side('right', `V${bottom - bottomRight}`, `${right} ${bottom - bottomRight}`),
    `Q${right} ${bottom} ${right - bottomRight} ${bottom}`,
    side('bottom', `H${left + bottomLeft}`, `${left + bottomLeft} ${bottom}`),
    `Q${left} ${bottom} ${left} ${bottom - bottomLeft}`,
    side('left', `V${top + topLeft}`, `${left} ${top + topLeft}`),
    `Q${left} ${top} ${left + topLeft} ${top}`,
  ].join('')
})

const joints = computed(() => {
  const { width, x, y } = area.value
  const count = props.tails ?? 0

  return Array.from({ length: count }, (_, index) => {
    const middle = x + (width * (index + 0.5)) / count

    // The joint of the brand mark: wider at its end than at its root.
    return `M${middle - 13} ${y + 0.5}l-5.500-9.500q-.8-1.500 1-1.500h35q1.800 0 1 1.500l-5.500 9.500z`
  }).join('')
})

const middle = computed(() => area.value.x + area.value.width / 2)
const centered = computed(() => props.center || props.tone === 'hatched')
const textX = computed(() => (centered.value ? middle.value : area.value.x + PADDING))
const line = computed(() => area.value.y + area.value.height / 2 + (props.locked ? 0 : 4))
const tag = computed(() => (props.title?.length ?? 0) * LETTER + 18)
</script>

<template>
  <g class="cell" :class="[tone, { center: centered }]">
    <path class="body" :d="outline" />
    <DiagramHatch v-if="tone === 'hatched'" :box="box" />
    <path v-if="tails" class="body joint" :d="joints" />
    <rect
      v-if="tone === 'hatched' && title"
      class="tag"
      rx="4"
      :x="middle - tag / 2"
      :y="line - 15"
      :width="tag"
      height="22"
    />
    <text v-if="title" class="mono name" :x="textX" :y="note ? line - 9 : line">{{ title }}</text>
    <text v-if="note" class="small note" :x="textX" :y="line + 10">{{ note }}</text>
    <text v-if="meta" class="mono note end" :x="area.x + area.width - PADDING" :y="line">
      {{ meta }}
    </text>
  </g>
</template>

<style>
.doc-diagram .cell {
  .body {
    fill: none;
    stroke: none;
  }

  .name {
    fill: var(--text);
  }

  .note {
    fill: #9d9d9d;
  }

  &.center :is(.name, .note):not(.end) {
    text-anchor: middle;
  }

  &.solid {
    .body {
      fill: #f3f3f3;
    }

    .name {
      fill: var(--ink);
    }

    .note {
      fill: #666;
    }
  }

  &.raised .body {
    fill: #2b2b2b;
    stroke: #3a3a3a;
  }

  &.plain .body {
    stroke: var(--hair-2);
  }

  &.empty {
    .body {
      stroke: rgba(255, 255, 255, 0.2);
      stroke-dasharray: 3 3;
    }

    .name,
    .note {
      fill: var(--quiet);
    }
  }

  &.hatched .body {
    fill: #232323;
  }

  &.hatched .name {
    fill: #cfcfcf;
  }

  .joint {
    stroke: none !important;
  }

  .tag {
    fill: var(--panel);
  }
}
</style>
