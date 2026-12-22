<script setup lang="ts">
/** The database: a body with a slot for its rows, lit once what is in it is committed. */
const props = defineProps<{
  /** "x y width height" */
  box: string
  /** Engraved under the slot. */
  name: string
  end?: string
}>()

const SIDE = 14
const RIM = 38
const GLOW = 5

const area = computed(() => {
  const [x = 0, y = 0, width = 0, height = 0] = props.box.split(' ').map(Number)

  return { height, width, x, y }
})

const slot = computed(() => {
  const { height, width, x, y } = area.value

  return { height: height - SIDE - RIM, width: width - 2 * SIDE, x: x + SIDE, y: y + SIDE }
})

const glow = computed(() => ({
  height: slot.value.height + 2 * GLOW,
  width: slot.value.width + 2 * GLOW,
  x: slot.value.x - GLOW,
  y: slot.value.y - GLOW,
}))
</script>

<template>
  <g class="database">
    <rect class="case" v-bind="area" rx="18" />
    <rect class="glow" v-bind="glow" rx="16" />
    <rect class="line" v-bind="glow" rx="16" />
    <rect class="slot" v-bind="slot" rx="11.500" />
    <text class="state" :x="area.x + 20" :y="area.y + area.height - 14">{{ name }}</text>
    <text
      v-if="end"
      class="state bright end"
      :x="area.x + area.width - 20"
      :y="area.y + area.height - 14"
    >
      {{ end }}
    </text>
  </g>
</template>

<style>
.doc-diagram .database {
  .case {
    fill: url('#diagram-body');
    stroke: url('#diagram-graphite-edge');
    filter: url('#diagram-lift');
  }

  .line {
    fill: none;
    stroke: rgba(255, 255, 255, 0.9);
  }

  .glow {
    stroke: rgba(255, 255, 255, 0.34);
  }

  .slot {
    fill: #0d0d0d;
  }
}
</style>
