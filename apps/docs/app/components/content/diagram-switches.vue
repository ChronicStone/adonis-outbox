<script setup lang="ts">
/** The queue is read from the right: the task next to the switch is the oldest. */
const STATES = [
  {
    done: '',
    heading: 'Switch off',
    note: 'NOTIFY stops new claims at once',
    on: false,
    queue: ['INV-2043', 'INV-2042', 'INV-2041'],
    running: 'INV-2040',
    summary: 'No retry spent, nothing expires',
  },
  {
    done: 'INV-2041',
    heading: 'Back on',
    note: 'The same rows, claimed again',
    on: true,
    queue: ['', '', 'INV-2043'],
    running: 'INV-2042',
    summary: 'Oldest due first',
  },
]
</script>

<template>
  <DiagramFrame
    label="While the mailer switch is off, three invoice.send tasks stay queued in Postgres and no worker claims them. The one that was already running finishes. When the switch is back on, workers claim the held tasks again, oldest due first: the first is done, the second is running and the third is next."
    wide="760 376"
    narrow="326 756"
  >
    <template #wide>
      <g v-for="(state, index) in STATES" :key="state.heading">
        <g :transform="`translate(0 ${index * 206})`">
          <text class="heading" y="13">{{ state.heading }}</text>
          <text x="104" y="13">{{ state.note }}</text>
          <text class="end" x="760" y="13">{{ state.summary }}</text>
          <DiagramBody box="0 34 400 126" name="OUTBOX_TASK" end="QUEUED" />
          <DiagramCell
            v-for="(invoice, place) in state.queue"
            :key="place"
            :box="`${17 + place * 123} 51 120 68`"
            :tone="invoice ? 'graphite' : 'well'"
            :label="invoice && 'invoice.send'"
            :title="invoice"
            code
          />
          <DiagramWire path="400,85 440,85" :lit="state.on" tip="none" />
          <text class="mono bright middle" x="474" y="54">mailer</text>
          <rect class="track" x="440" y="67" width="68" height="36" rx="18" />
          <circle
            class="knob"
            :class="{ on: state.on }"
            :cx="state.on ? 490 : 458"
            cy="85"
            r="14"
          />
          <text class="state middle" :class="{ bright: state.on }" x="474" y="125">
            {{ state.on ? 'ON' : 'OFF' }}
          </text>
          <DiagramWire v-if="state.on" path="508,85 549,85" lit />
          <DiagramWire v-else path="516,85 549,85" faint tip="none" />
          <DiagramCell
            box="556 51 204 68"
            tone="light"
            label="invoice.send"
            :title="state.running"
            code
            state="RUNNING"
          />
          <DiagramCell
            v-if="state.done"
            box="556 123 204 44"
            tone="graphite"
            :title="state.done"
            code
            state="DONE"
          />
          <text v-else x="571" y="144">Already claimed, it finishes</text>
        </g>
      </g>
    </template>
    <template #narrow>
      <g v-for="(state, index) in STATES" :key="state.heading">
        <g :transform="`translate(0 ${index * 392})`">
          <text class="heading" y="13">{{ state.heading }}</text>
          <text y="35">{{ state.note }}</text>
          <DiagramBody box="0 54 326 126" name="OUTBOX_TASK" end="QUEUED" />
          <DiagramCell
            v-for="(invoice, place) in state.queue"
            :key="place"
            :box="`${17 + place * 98.5} 71 95 68`"
            :tone="invoice ? 'graphite' : 'well'"
            :label="invoice && 'invoice.send'"
            :title="invoice"
            code
            center
          />
          <DiagramWire path="163,180 163,202" :lit="state.on" tip="none" />
          <text class="mono bright end" x="115" y="224">mailer</text>
          <rect class="track" x="129" y="202" width="68" height="36" rx="18" />
          <circle
            class="knob"
            :class="{ on: state.on }"
            :cx="state.on ? 179 : 147"
            cy="220"
            r="14"
          />
          <text class="state" :class="{ bright: state.on }" x="211" y="224">
            {{ state.on ? 'ON' : 'OFF' }}
          </text>
          <DiagramWire v-if="state.on" path="163,238 163,261" lit />
          <DiagramWire v-else path="163,246 163,264" faint tip="none" />
          <DiagramCell
            box="0 268 326 48"
            tone="light"
            :title="state.running"
            code
            state="RUNNING"
          />
          <DiagramCell
            v-if="state.done"
            box="0 320 326 44"
            tone="graphite"
            :title="state.done"
            code
            state="DONE"
          />
          <text v-else x="15" y="338">Already claimed, it finishes</text>
        </g>
      </g>
    </template>
    A held task is an ordinary <code>QUEUED</code> row. A change wakes listening workers with
    <code>NOTIFY</code>. The others notice within <code>switchCacheMs</code>, 5 seconds by default.
  </DiagramFrame>
</template>

<style scoped>
.track {
  fill: #0f0f0f;
  stroke: url('#diagram-well-edge');
}

.knob {
  fill: url('#diagram-graphite');
  stroke: url('#diagram-graphite-edge');
  filter: url('#diagram-lift');

  &.on {
    fill: url('#diagram-light');
    stroke: none;
  }
}
</style>
