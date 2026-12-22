<script setup lang="ts">
const MINUTES_IN_DAY = 1440
const JITTER = 0.2

const LADDER = [
  { label: '1 min', minutes: 1, short: '1m' },
  { label: '5 min', minutes: 5, short: '5m' },
  { label: '30 min', minutes: 30, short: '30m' },
  { label: '2 h', minutes: 120, short: '2h' },
  { label: '6 h', minutes: 360, short: '6h' },
  { label: '12 h', minutes: 720, short: '12h' },
  { label: '24 h', minutes: MINUTES_IN_DAY, short: '24h' },
]

const NTH = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th']

/** Heights are on a log scale. Across a step is its delay, whose last fifth is the jitter. */
const climb = (pitch: number, width: number, ground: number, tallest: number) =>
  LADDER.map(({ label, minutes, short }, index) => {
    const height = 26 + ((tallest - 26) * Math.log(minutes)) / Math.log(MINUTES_IN_DAY)
    const [x, y] = [index * pitch, ground - height]
    const early = width * JITTER

    return {
      box: { height, width, x, y },
      edge: `M${x} ${y}H${x + width}`,
      hatch: `${x + width - early - 2} ${y - 1} ${early + 4} ${height + 2}`,
      label,
      middle: x + width / 2,
      nth: NTH[index],
      short,
      y,
    }
  })

const wide = climb(96.8, 82, 256, 204)
const narrow = climb(39.4, 32, 236, 150)
</script>

<template>
  <DiagramFrame
    label="Seven retries wait 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours, 12 hours and 24 hours, each up to 20% less with a jitter of 0.2. The eighth failed run is FAILED and stays visible. taskWait spends no retry: the task waits until a time, or until outbox.release() makes it due now."
    wide="760 446"
    narrow="326 442"
  >
    <template #wide>
      <text class="heading" y="13">After each failed run</text>
      <DiagramHatch box="-3 27 22 18" :gap="4" />
      <text class="mono bright" x="26" y="40">retryJitter: 0.2</text>
      <text x="150" y="40">lands up to 20% sooner</text>
      <g v-for="{ box, edge, hatch, label, middle, nth, y } in wide" :key="label">
        <rect class="step" v-bind="box" />
        <DiagramHatch :box="hatch" :gap="5" />
        <path class="glow" :d="edge" />
        <path class="edge" :d="edge" />
        <text class="name middle" :x="middle" :y="y - 13">{{ label }}</text>
        <text class="small quiet middle" :x="middle" y="278">{{ nth }}</text>
      </g>
      <DiagramCell box="677.6 208 82 48" tone="graphite" title="FAILED" code center />
      <text class="small quiet middle" x="718.6" y="278">8th</text>

      <text class="heading" y="341">While it waits</text>
      <text class="mono bright" x="122" y="341">taskWait({ until })</text>
      <text class="end" x="760" y="341">No retry spent</text>
      <DiagramCell box="0 360 760 56" tone="well" :radius="13" />
      <DiagramCell box="4 364 424 48" tone="graphite" title="QUEUED" code />
      <DiagramCell box="432 364 112 48" tone="light" title="Due now" center />
      <text class="mono quiet end" x="742" y="392">until</text>
      <DiagramWire path="450,438 450,412" tip="dot" />
      <text class="mono bright" x="462" y="441">outbox.release()</text>
    </template>
    <template #narrow>
      <text class="heading" y="13">After each failed run</text>
      <DiagramHatch box="-3 23 22 18" :gap="4" />
      <text class="mono bright" x="26" y="36">retryJitter: 0.2</text>
      <text x="26" y="56">up to 20% sooner</text>
      <g v-for="{ box, edge, hatch, middle, nth, short, y } in narrow" :key="short">
        <rect class="step" v-bind="box" />
        <DiagramHatch :box="hatch" :gap="4" />
        <path class="glow" :d="edge" />
        <path class="edge" :d="edge" />
        <text class="mono bright middle" :x="middle" :y="y - 11">{{ short }}</text>
        <text class="small quiet middle" :x="middle" y="257">{{ nth }}</text>
      </g>
      <text class="state bright end" x="326" y="191">FAILED</text>
      <DiagramCell box="291.2 202 34 34" tone="graphite" />
      <path class="cross" d="M303.700 214.500l9 9M312.700 214.500l-9 9" />
      <text class="small quiet middle" x="308" y="257">8th</text>

      <text class="heading" y="317">While it waits</text>
      <text class="end" x="326" y="317">No retry spent</text>
      <text class="mono bright" y="339">taskWait({ until })</text>
      <DiagramCell box="0 356 326 56" tone="well" :radius="13" />
      <DiagramCell box="4 360 148 48" tone="graphite" title="QUEUED" code />
      <DiagramCell box="156 360 92 48" tone="light" title="Due now" center />
      <text class="mono quiet end" x="310" y="388">until</text>
      <DiagramWire path="174,434 174,408" tip="dot" />
      <text class="mono bright" x="186" y="437">outbox.release()</text>
    </template>
    Heights are on a log scale. A <code>FAILED</code> task stays visible until an operator requeues
    or ignores it.
  </DiagramFrame>
</template>

<style scoped>
.step {
  fill: url('#diagram-step');
}

.edge {
  stroke: #fff;
  stroke-width: 1.5;
}

.cross {
  stroke: #f2f2f2;
  stroke-width: 1.5;
  stroke-linecap: round;
}
</style>
