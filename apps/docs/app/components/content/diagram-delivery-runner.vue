<script setup lang="ts">
const ENDS = [
  { label: 'Accepted', state: 'SENT', tone: 'light' },
  { label: 'Refused, safe to retry', state: 'FAILED', tone: 'graphite' },
  { label: 'No answer, held', state: 'DELIVERY_UNCERTAIN', tone: 'stall' },
] as const
</script>

<template>
  <DiagramFrame
    label="The runner claims a planned delivery as PROCESSING, then marks it DELIVERY_UNCERTAIN in Postgres before it calls send(). If the provider accepts, the delivery is SENT. If it refuses, nothing left and the delivery is retried. After a timeout or a crash, the mark stays and the message is held for an operator."
    wide="760 232"
    narrow="326 556"
  >
    <template #wide>
      <DiagramBody box="0 66 430 124" name="POSTGRES" end="COMMIT" />
      <DiagramCell box="17 83 96 66" tone="graphite" title="PLANNED" code center />
      <DiagramCell box="117 83 112 66" tone="graphite" title="PROCESSING" code center />
      <DiagramCell
        box="233 83 180 66"
        tone="light"
        label="Marked before the call"
        title="DELIVERY_UNCERTAIN"
        code
      />
      <DiagramWire path="430,116 462,116" lit tip="none" />
      <circle class="provider" cx="498" cy="116" r="36" />
      <text class="mono bright middle" x="498" y="120">send()</text>
      <text class="small quiet middle" x="498" y="174">Provider</text>
      <g v-for="({ label, state, tone }, index) in ENDS" :key="state">
        <DiagramWire :path="`534,116 577,${34 + index * 82}`" curve="x" />
        <DiagramCell
          :box="`584 ${index * 82} 176 68`"
          :tone="tone"
          :label="label"
          :title="state"
          code
        />
      </g>
    </template>
    <template #narrow>
      <DiagramBody box="0 0 326 220" name="POSTGRES" end="COMMIT" />
      <DiagramCell box="17 17 292 44" tone="graphite" title="PLANNED" code />
      <DiagramCell box="17 65 292 44" tone="graphite" title="PROCESSING" code />
      <DiagramCell
        box="17 113 292 66"
        tone="light"
        label="Marked before the call"
        title="DELIVERY_UNCERTAIN"
        code
      />
      <DiagramWire path="163,220 163,248" lit tip="none" />
      <circle class="provider" cx="163" cy="284" r="36" />
      <text class="mono bright middle" x="163" y="288">send()</text>
      <text class="small quiet" x="212" y="288">Provider</text>
      <DiagramWire path="127,284 14,284 14,374 33,374" />
      <DiagramWire path="14,350 14,448 33,448" />
      <DiagramWire path="14,424 14,522 33,522" />
      <DiagramCell
        v-for="({ label, state, tone }, index) in ENDS"
        :key="state"
        :box="`40 ${340 + index * 74} 286 66`"
        :tone="tone"
        :label="label"
        :title="state"
        code
      />
    </template>
    The mark is written first, so a crash or a timeout leaves it in place. A held message is never
    sent again by itself: it waits for an operator. <code>mayHaveLeft</code> tells a refusal from a
    silence.
  </DiagramFrame>
</template>

<style scoped>
.provider {
  fill: #1b1b1b;
  stroke: rgba(255, 255, 255, 0.4);
  stroke-width: 1.25;
}
</style>
