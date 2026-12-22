<script setup lang="ts">
const WIDE = [
  { again: false, at: '0 0', width: 366 },
  { again: true, at: '394 0', width: 366 },
]

const NARROW = [
  { again: false, at: '0 0', width: 326 },
  { again: true, at: '0 474', width: 326 },
]
</script>

<template>
  <DiagramFrame
    label="The first delivery of evt_3Nf8 writes its id in outbox_inbox, marks the invoice as paid and records the task that sends the receipt, in one transaction, then answers 204. The second delivery finds the id already filed, runs nothing, returns duplicate: true and answers 204 too."
    wide="760 416"
    narrow="326 890"
  >
    <template v-for="(deliveries, name) in { narrow: NARROW, wide: WIDE }" #[name] :key="name">
      <g v-for="{ again, at, width } in deliveries" :key="at" :transform="`translate(${at})`">
        <text class="heading" y="13">{{ again ? 'The same event, again' : 'First delivery' }}</text>
        <text class="end" :x="width" y="13">{{ again ? 'Nothing runs' : 'One commit' }}</text>
        <DiagramCell
          :box="`${width / 2 - 62} 36 124 40`"
          tone="graphite"
          title="evt_3Nf8"
          code
          center
        />
        <DiagramWire :path="`${width / 2},76 ${width / 2},103`" :lit="!again" />
        <DiagramBody
          :box="`0 110 ${width} 230`"
          name="POSTGRES · TX"
          :end="again ? 'duplicate: true' : 'COMMIT'"
        />
        <DiagramCell
          :box="`17 127 ${width - 34} 60`"
          tone="light"
          title="outbox_inbox"
          :state="again ? 'ALREADY FILED' : 'evt_3Nf8'"
          :locked="!again"
        />
        <template v-if="again">
          <text class="empty" x="32" y="219">invoices</text>
          <text class="state quiet end" :x="width - 32" y="219">UNTOUCHED</text>
          <path class="grid" :d="`M32 242.500H${width - 32}`" />
          <text class="empty" x="32" y="275">outbox_task</text>
          <text class="state quiet end" :x="width - 32" y="275">NO SECOND TASK</text>
        </template>
        <template v-else>
          <DiagramCell
            :box="`17 187 ${width - 34} 60`"
            tone="graphite"
            title="invoices"
            state="PAID"
            locked
            :tails="3"
          />
          <DiagramCell
            :box="`17 247 ${width - 34} 52`"
            tone="light"
            title="outbox_task"
            state="receipt.send"
            :tails="3"
          />
        </template>
        <DiagramWire :path="`${width / 2},340 ${width / 2},369`" />
        <DiagramCell
          :box="`${width / 2 - 62} 376 124 40`"
          tone="graphite"
          title="204"
          code
          center
        />
      </g>
    </template>
    The id of the event commits with the work, so it is filed only if the work was done. A unique
    index on the consumer and the message id stops the second delivery.
  </DiagramFrame>
</template>

<style scoped>
.empty {
  font-size: 15.5px;
  letter-spacing: -0.02em;
  fill: #8a8a8a;
}
</style>
