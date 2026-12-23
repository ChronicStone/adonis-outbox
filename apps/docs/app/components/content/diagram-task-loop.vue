<script setup lang="ts">
const STAGES = [
  { by: 'your transaction', name: 'Record', tone: 'graphite' },
  { by: 'SKIP LOCKED', engraved: true, name: 'Claim', tone: 'graphite' },
  { by: 'your handler', name: 'Run', tone: 'light' },
  { by: 'one commit', name: 'Settle', tone: 'graphite' },
] as const

const ENDS = ['DONE', 'SKIPPED', 'FAILED']
</script>

<template>
  <DiagramFrame
    label="A task is recorded in your transaction, claimed by one worker with SKIP LOCKED, run by your handler and settled in one commit, as DONE, SKIPPED or FAILED. A retry or a wait goes from settle back to claim. When the worker dies during the run, the task is reclaimed and goes back to claim too."
    wide="760 172"
    narrow="326 382"
  >
    <template #wide>
      <g v-for="(stage, index) in STAGES" :key="stage.name">
        <DiagramCell :box="`${index * 156} 24 122 76`" :tone="stage.tone" :radius="14" />
        <text
          class="name middle"
          :class="{ ink: stage.tone === 'light' }"
          :x="index * 156 + 61"
          y="59"
        >
          {{ stage.name }}
        </text>
        <text
          class="middle"
          :class="['engraved' in stage ? 'state' : 'small', { dim: stage.tone === 'light' }]"
          :x="index * 156 + 61"
          y="80"
        >
          {{ stage.by }}
        </text>
      </g>
      <DiagramWire path="122,62 149,62" />
      <DiagramWire path="278,62 305,62" lit />
      <DiagramWire path="434,62 461,62" />
      <g v-for="(end, index) in ENDS" :key="end">
        <DiagramWire :path="`590,62 637,${18 + index * 44}`" curve="x" />
        <DiagramCell :box="`644 ${index * 44} 116 36`" tone="graphite" :title="end" code center />
      </g>

      <DiagramWire path="529,100 529,170 217,170 217,107" :bend="30" />
      <DiagramWire path="373,100 373,170" tip="none" />
      <text class="small bright end" x="515" y="130">Retry or wait</text>
      <text class="small quiet end" x="515" y="148">when it is due</text>
      <text class="small bright end" x="361" y="130">Reclaim</text>
      <text class="small quiet end" x="361" y="148">the worker died</text>
    </template>
    <template #narrow>
      <g v-for="(stage, index) in STAGES" :key="stage.name">
        <DiagramCell :box="`104 ${index * 82} 222 52`" :tone="stage.tone" :radius="12" />
        <text class="name" :class="{ ink: stage.tone === 'light' }" x="121" :y="index * 82 + 31">
          {{ stage.name }}
        </text>
        <text
          class="end"
          :class="['engraved' in stage ? 'state' : 'small', { dim: stage.tone === 'light' }]"
          x="310"
          :y="index * 82 + 31"
        >
          {{ stage.by }}
        </text>
        <DiagramWire
          :path="`215,${index * 82 + 52} 215,${index * 82 + 75}`"
          :lit="stage.name === 'Claim'"
        />
      </g>
      <DiagramCell box="104 328 222 54" tone="well" :radius="13" />
      <DiagramCell
        v-for="(end, index) in ENDS"
        :key="end"
        :box="`${108 + index * 72.7} 332 68.600 46`"
        tone="graphite"
        :title="end"
        code
        center
      />

      <DiagramWire path="104,272 8,272 8,108 97,108" :bend="24" />
      <DiagramWire path="104,190 8,190" tip="none" />
      <text class="small bright" x="22" y="180">Reclaim</text>
      <text class="small bright" x="22" y="262">Retry, wait</text>
    </template>
    Every way back goes through a new claim. An operator can also end a queued task, as
    <code>CANCELLED</code>.
  </DiagramFrame>
</template>

<style scoped>
.dim {
  fill: #5e5e5e;
}
</style>
