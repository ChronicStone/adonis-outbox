<script setup lang="ts">
const RETURNS = [
  { cost: 'retries reset', name: 'taskAgain', when: 'at its time' },
  { cost: '1 retry spent', name: 'taskRetry', when: 'after a delay' },
  { cost: '0 retries spent', name: 'taskWait', when: 'until released' },
  { cost: '1 retry spent', name: 'lease lost', when: 'at once' },
]

const ENDS = [
  { by: 'taskDone()', state: 'DONE' },
  { by: 'taskSkip()', state: 'SKIPPED' },
  { by: 'taskFail()', state: 'FAILED' },
]
</script>

<template>
  <DiagramFrame
    label="A worker claims a queued task and runs it. taskDone, taskSkip and taskFail end it as DONE, SKIPPED or FAILED. taskAgain, taskRetry, a thrown error, taskWait and an expired lease queue it again. An operator can cancel a queued task, and requeue one that was skipped, failed or cancelled."
    wide="760 346"
    narrow="326 680"
  >
    <template #wide>
      <DiagramCell box="0 42 166 76" tone="graphite" title="QUEUED" code center :radius="14" />
      <DiagramCell box="306 42 168 76" tone="light" title="RUNNING" code center :radius="14" />
      <DiagramWire path="166,80 299,80" lit />
      <text class="middle bright" x="233" y="67">A worker claims it</text>
      <text class="state middle quiet" x="233" y="101">SKIP LOCKED</text>

      <g v-for="({ by, state }, index) in ENDS" :key="state">
        <DiagramWire :path="`474,80 549,${24 + index * 56}`" curve="x" />
        <DiagramCell
          :box="`556 ${index * 56} 180 48`"
          tone="graphite"
          :title="state"
          code
          :state="by"
        />
      </g>

      <DiagramWire path="386,118 386,195" />
      <DiagramWire path="104,202 104,125" />
      <text class="middle" x="245" y="165">Four ways back to the queue</text>
      <DiagramCell box="28 202 446 104" tone="well" :radius="13" />
      <g v-for="({ cost, name, when }, index) in RETURNS" :key="name">
        <DiagramCell :box="`${32 + index * 110.5} 206 106.5 96`" tone="graphite" />
        <text class="mono bright middle" :x="85.25 + index * 110.5" y="237">{{ name }}</text>
        <text class="small bright middle" :x="85.25 + index * 110.5" y="260">{{ when }}</text>
        <text class="small middle" :x="85.25 + index * 110.5" y="279">{{ cost }}</text>
      </g>

      <text x="556" y="244">An operator, while it is queued</text>
      <DiagramCell box="556 258 180 48" tone="graphite" title="CANCELLED" code state="cancel()" />
      <DiagramWire path="736,80 753,80 753,338 428,338" faint tip="none" />
      <DiagramWire path="336,338 12,338 12,125" faint />
      <DiagramWire path="736,136 751,136" faint tip="none" />
      <DiagramWire path="736,282 751,282" faint tip="none" />
      <text class="mono middle" x="382" y="342">requeue()</text>
    </template>
    <template #narrow>
      <DiagramCell box="0 0 326 56" tone="graphite" title="QUEUED" code center :radius="14" />
      <DiagramCell box="46 114 280 56" tone="light" title="RUNNING" code center :radius="14" />
      <DiagramWire path="186,56 186,107" lit />
      <text class="bright" x="200" y="89">A worker claims it</text>

      <DiagramWire path="150,170 150,207" />
      <text x="164" y="195">Back to the queue</text>
      <DiagramCell box="46 214 250 172" tone="well" :radius="13" />
      <g v-for="({ cost, name, when }, index) in RETURNS" :key="name">
        <DiagramCell
          :box="`${50 + (index % 2) * 123} ${218 + Math.floor(index / 2) * 84} 119 80`"
          tone="graphite"
        />
        <g
          :transform="`translate(${109.5 + (index % 2) * 123} ${218 + Math.floor(index / 2) * 84})`"
        >
          <text class="mono bright middle" y="26">{{ name }}</text>
          <text class="small bright middle" y="46">{{ when }}</text>
          <text class="small middle" y="64">{{ cost }}</text>
        </g>
      </g>
      <DiagramWire path="46,300 28,300 28,63" />

      <DiagramWire path="312,170 312,556 302,556" />
      <g v-for="({ by, state }, index) in ENDS" :key="state">
        <DiagramWire v-if="index < 2" :path="`312,${444 + index * 56} 302,${444 + index * 56}`" />
        <DiagramCell
          :box="`46 ${420 + index * 56} 250 48`"
          tone="graphite"
          :title="state"
          code
          :state="by"
        />
        <DiagramWire
          v-if="index"
          :path="`46,${444 + index * 56} 10,${444 + index * 56}`"
          faint
          tip="none"
        />
      </g>
      <text x="46" y="618">An operator, while it is queued</text>
      <DiagramCell box="46 632 250 48" tone="graphite" title="CANCELLED" code state="cancel()" />
      <DiagramWire path="46,656 10,656 10,63" faint />
    </template>
    A thrown error is a <code>taskRetry</code>, and a task with no retry left ends as
    <code>FAILED</code>. The dotted way back is an operator's <code>requeue()</code>.
  </DiagramFrame>
</template>
