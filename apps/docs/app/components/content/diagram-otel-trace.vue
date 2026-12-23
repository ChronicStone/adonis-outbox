<script setup lang="ts">
const ATTRIBUTES = [
  { name: 'task.kind', value: 'invoice.send' },
  { name: 'task.attempt', value: '1' },
  { name: 'task.outcome', value: 'DONE' },
]
</script>

<template>
  <DiagramFrame
    label="Two traces. In the request, the span outbox.record is a child of POST /invoices. Later, in the worker, the span task invoice.send is the root of its own trace. It carries task.kind, task.attempt and task.outcome, and the span delivery invoice.send is its child."
    wide="760 426"
    narrow="326 516"
  >
    <template #wide>
      <text class="heading" y="13">The request</text>
      <text class="end" x="760" y="13">Your trace, with one more span</text>
      <text class="mono bright" y="66">POST /invoices</text>
      <DiagramCell box="210 34 550 56" tone="well" :radius="13" />
      <DiagramCell box="214 38 190 48" tone="graphite" title="Your HTTP span" />
      <DiagramWire path="6,78 6,126 18,126" tip="none" :bend="8" />
      <text class="mono bright" x="26" y="130">outbox.record</text>
      <DiagramCell box="210 98 550 56" tone="well" :radius="13" />
      <DiagramCell box="268 102 104 48" tone="light" title="In your tx" center />

      <text class="heading" y="217">The worker</text>
      <text class="end" x="760" y="217">A trace of its own</text>
      <text class="mono bright" y="270">task invoice.send</text>
      <DiagramCell box="210 238 550 124" tone="well" :radius="13" />
      <DiagramCell box="386 242 370 60" tone="light" title="One attempt" locked />
      <DiagramCell box="386 302 370 56" tone="graphite" :tails="2" />
      <g v-for="({ name, value }, index) in ATTRIBUTES" :key="name">
        <text class="small" :x="401 + index * 126" y="326">{{ name }}</text>
        <text class="mono bright" :x="401 + index * 126" y="344">{{ value }}</text>
      </g>
      <DiagramWire path="6,282 6,394 18,394" tip="none" :bend="8" />
      <text class="mono bright" x="26" y="398">delivery invoice.send</text>
      <DiagramCell box="210 370 550 56" tone="well" :radius="13" />
      <DiagramCell box="446 374 248 48" tone="light" title="DeliveryRunner" />

      <DiagramWire path="320,150 320,266 379,266" faint />
      <text class="mono" x="332" y="189">task.trace_id</text>
    </template>
    <template #narrow>
      <text class="heading" y="13">The request</text>
      <text class="mono bright" y="44">POST /invoices</text>
      <DiagramCell box="0 56 326 48" tone="well" :radius="12" />
      <DiagramCell box="4 60 146 40" tone="graphite" title="Your HTTP span" />
      <DiagramWire path="6,104 6,124 16,124" tip="none" :bend="8" />
      <text class="mono bright" x="24" y="128">outbox.record</text>
      <DiagramCell box="0 140 326 48" tone="well" :radius="12" />
      <DiagramCell box="38 144 92 40" tone="light" title="In your tx" center />

      <text class="heading" y="245">The worker</text>
      <text class="end" x="326" y="245">A trace of its own</text>
      <text class="mono bright" y="276">task invoice.send</text>
      <DiagramCell box="0 288 326 144" tone="well" :radius="12" />
      <DiagramCell box="98 292 224 56" tone="light" title="One attempt" locked />
      <DiagramCell box="98 348 224 80" tone="graphite" :tails="2" />
      <g v-for="({ name, value }, index) in ATTRIBUTES" :key="name">
        <text class="small" x="113" :y="371 + index * 20">{{ name }}</text>
        <text class="mono bright end" x="307" :y="371 + index * 20">{{ value }}</text>
      </g>
      <DiagramWire path="6,432 6,452 16,452" tip="none" :bend="8" />
      <text class="mono bright" x="24" y="456">delivery invoice.send</text>
      <DiagramCell box="0 468 326 48" tone="well" :radius="12" />
      <DiagramCell box="136 472 150 40" tone="light" title="DeliveryRunner" />
    </template>
    White spans come from <code>OutboxInstrumentation</code>. They never hold a payload or a result.
    With <code>getCorrelationId</code>, <code>task.trace_id</code> names the request that recorded
    the task.
  </DiagramFrame>
</template>
