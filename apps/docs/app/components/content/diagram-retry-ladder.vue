<script setup lang="ts">
const MINUTES_IN_DAY = 1440
const JITTER = 0.2
const PITCH = 28
const BAR = 18

const LADDER = [
  { label: '1m', minutes: 1, run: '1st' },
  { label: '5m', minutes: 5, run: '2nd' },
  { label: '30m', minutes: 30, run: '3rd' },
  { label: '2h', minutes: 120, run: '4th' },
  { label: '6h', minutes: 360, run: '5th' },
  { label: '12h', minutes: 720, run: '6th' },
  { label: '24h', minutes: MINUTES_IN_DAY, run: '7th' },
]

/** On a log scale, 20% of any delay is the same width. */
const ladder = (left: number, top: number, shortest: number, longest: number) => {
  const unit = (longest - shortest) / Math.log(MINUTES_IN_DAY)
  const jitter = -Math.log(1 - JITTER) * unit

  return LADDER.map(({ label, minutes, run }, index) => {
    const width = shortest + Math.log(minutes) * unit
    const y = top + index * PITCH

    return {
      bar: `${left} ${y} ${width - jitter} ${BAR}`,
      early: `${left + width - jitter} ${y} ${jitter} ${BAR}`,
      end: left + width,
      label,
      line: y + BAR / 2 + 4,
      run,
    }
  })
}

const wide = ladder(92, 40, 44, 600)
const narrow = ladder(38, 68, 24, 252)
</script>

<template>
  <DiagramFrame
    label="Seven retries wait 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours, 12 hours and 24 hours, each up to 20% less with a jitter of 0.2. The eighth failed run is FAILED and stays visible. taskWait spends no retry: the task waits until a time, or until outbox.release() makes it due now."
    wide="760 402"
    narrow="326 464"
  >
    <template #wide>
      <text class="title" y="13">Delay after each failed run</text>
      <DiagramHatch box="486 3 16 11" />
      <text class="mono bright" x="512" y="13">retryJitter: 0.2</text>
      <text class="end" x="760" y="13">up to 20% sooner</text>
      <g v-for="{ bar, early, end, label, line, run } in wide" :key="run">
        <text class="quiet" :y="line">{{ run }}</text>
        <DiagramCell :box="bar" tone="raised" round="none" />
        <DiagramHatch :box="early" />
        <path class="moment" :d="`M${end} ${line - 13}v18`" />
        <text class="mono bright" :x="end + 12" :y="line">{{ label }}</text>
      </g>
      <text class="quiet" y="253">8th</text>
      <DiagramCell box="92 236 76 26" tone="plain" title="FAILED" center />
      <text x="182" y="253">Stays visible until an operator requeues it</text>

      <path class="hair" d="M0 294.500H760" />

      <text class="title" y="331">Waiting</text>
      <text class="mono bright" x="92" y="331">taskWait({ until })</text>
      <text class="end" x="760" y="331">0 retries spent</text>
      <DiagramCell box="92 348 270 26" tone="raised" round="left" title="QUEUED" />
      <DiagramCell box="362 348 90 26" tone="solid" round="none" title="due now" center />
      <DiagramCell box="452 348 240 26" tone="empty" round="right" open="left" />
      <DiagramWire path="370.5,402 370.5,376" />
      <text class="mono bright" x="384" y="397">outbox.release()</text>
      <text class="mono end" x="692" y="397">until</text>
    </template>
    <template #narrow>
      <text class="title" y="13">Delay after each failed run</text>
      <DiagramHatch box="0 27 16 11" :gap="4" />
      <text class="mono bright" x="24" y="37">retryJitter: 0.2</text>
      <text class="end" x="326" y="37">up to 20% sooner</text>
      <g v-for="{ bar, early, end, label, line, run } in narrow" :key="run">
        <text class="quiet" :y="line">{{ run }}</text>
        <DiagramCell :box="bar" tone="raised" round="none" />
        <DiagramHatch :box="early" :gap="4" />
        <path class="moment" :d="`M${end} ${line - 13}v18`" />
        <text class="mono bright" :x="end + 8" :y="line">{{ label }}</text>
      </g>
      <text class="quiet" y="281">8th</text>
      <DiagramCell box="38 264 70 26" tone="plain" title="FAILED" center />
      <text x="120" y="281">Visible until requeued</text>

      <path class="hair" d="M0 322.500H326" />

      <text class="title" y="363">Waiting</text>
      <text class="end" x="326" y="363">0 retries spent</text>
      <text class="mono bright" y="387">taskWait({ until })</text>
      <DiagramCell box="0 404 120 30" tone="raised" round="left" title="QUEUED" />
      <DiagramCell box="120 404 78 30" tone="solid" round="none" title="due now" center />
      <DiagramCell box="198 404 128 30" tone="empty" round="right" open="left" />
      <DiagramWire path="128.5,462 128.5,436" />
      <text class="mono bright" x="140" y="457">outbox.release()</text>
      <text class="mono end" x="326" y="457">until</text>
    </template>
    Bars are on a log scale. A failure climbs the ladder. A wait does not, however long it lasts.
  </DiagramFrame>
</template>
