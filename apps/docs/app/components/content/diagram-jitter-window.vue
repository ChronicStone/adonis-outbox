<script setup lang="ts">
const JITTER = 0.2

/** What `random` gave each task: its place in the window. */
const DRAWS = [0.04, 0.28, 0.45, 0.76, 0.95]

/** The step from end to end, whose last fifth is the window. */
const lay = (width: number, y: number, thickness: number) => {
  const [start, end] = [4, width - 4]
  const opens = end - (end - start) * JITTER
  const room = end - opens - thickness - 14

  return {
    end,
    opens,
    runs: DRAWS.map((draw) => ({
      height: 36,
      rx: thickness / 2,
      width: thickness,
      x: opens + 8 + draw * room,
      y: y + 6,
    })),
    wait: `${start} ${y} ${opens - start - 2} 48`,
    window: `${opens + 2} ${y} ${end - opens - 2} 48`,
  }
}

const wide = lay(760, 64, 7)
const narrow = lay(326, 86, 4)
</script>

<template>
  <DiagramFrame
    label="Five tasks failed together and wait for the same 2 hour step. With a retryJitter of 0.2, each one runs at a random moment between 96 minutes, which is 0.8 times the step, and 120 minutes, the whole step."
    wide="760 144"
    narrow="326 164"
  >
    <template #wide>
      <text class="heading" y="13">Five tasks failed together</text>
      <text class="mono bright" x="214" y="13">retryJitter: 0.2</text>
      <text class="end" x="760" y="13">They come back spread out</text>
      <text class="small bright end" :x="wide.opens" y="48">96 min</text>
      <text class="small bright end" :x="wide.end" y="48">120 min</text>
      <DiagramCell box="0 60 760 56" tone="well" :radius="13" />
      <DiagramCell :box="wide.wait" tone="graphite" title="All five wait" />
      <DiagramCell :box="wide.window" tone="stall" />
      <rect v-for="run in wide.runs" :key="run.x" class="run" v-bind="run" />
      <text class="mono end" :x="wide.opens" y="140">0.8 × 2 h</text>
      <text class="mono end" :x="wide.end" y="140">1 × 2 h</text>
    </template>
    <template #narrow>
      <text class="heading" y="13">Five tasks failed together</text>
      <text class="mono bright end" x="326" y="13">retryJitter: 0.2</text>
      <text y="35">They come back spread out</text>
      <text class="small bright end" :x="narrow.opens" y="70">96 min</text>
      <text class="small bright end" :x="narrow.end" y="70">120 min</text>
      <DiagramCell box="0 82 326 56" tone="well" :radius="13" />
      <DiagramCell :box="narrow.wait" tone="graphite" title="All five wait" />
      <DiagramCell :box="narrow.window" tone="stall" />
      <rect v-for="run in narrow.runs" :key="run.x" class="run" v-bind="run" />
      <text class="mono end" :x="narrow.opens" y="160">0.8 × 2 h</text>
      <text class="mono end" :x="narrow.end" y="160">1 × 2 h</text>
    </template>
    Each delay is <code>step × (1 − retryJitter + random × retryJitter)</code>, where
    <code>random</code> is drawn from 0 to 1 for each retry.
  </DiagramFrame>
</template>

<style scoped>
.run {
  fill: url('#diagram-light');
  filter: url('#diagram-lift');
}
</style>
