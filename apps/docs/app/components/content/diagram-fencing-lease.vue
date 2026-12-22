<template>
  <DiagramFrame
    label="Worker 1 claims a task with token a7f2, sends two heartbeats, then stalls. Two minutes after the last heartbeat its lease expires and the task is queued again. Worker 2 claims it with token c91e, sends the e-mail and settles it as DONE. When worker 1 wakes up, its fence finds another token and throws E_TASK_LEASE_LOST, so it sends nothing."
    wide="760 330"
    narrow="326 556"
  >
    <template #wide>
      <path class="grid" d="M100.500 24V330M231.500 24V330M361.500 24V330M623.500 24V330" />
      <text class="small quiet" x="100" y="11">0</text>
      <text class="small quiet middle" x="231" y="11">1 min</text>
      <text class="small quiet middle" x="361" y="11">2 min</text>
      <text class="bright" x="504" y="12">Lease expires</text>
      <text class="small quiet middle" x="623" y="11">4 min</text>

      <text class="name" y="67">Worker 1</text>
      <DiagramCell box="96 34 664 56" tone="well" :radius="13" />
      <DiagramCell box="100 38 129 48" tone="light" title="#a7f2" code />
      <DiagramCell box="233 38 256 48" tone="stall" title="GC pause" center />
      <text class="quiet middle" x="551" y="67">Still asleep</text>
      <DiagramCell box="608 38 148 48" tone="graphite" label="fence() throws" />
      <text class="state bright" x="623" y="74">E_TASK_LEASE_LOST</text>

      <text class="name" y="185">The row</text>
      <DiagramCell box="96 152 664 56" tone="well" :radius="13" />
      <DiagramCell box="100 156 389 48" tone="graphite" title="#a7f2" code state="RUNNING" />
      <text class="state quiet middle" x="526" y="184">QUEUED</text>
      <DiagramCell box="558 156 136 48" tone="graphite" title="#c91e" code state="RUNNING" />
      <DiagramCell box="698 156 58 48" tone="graphite" />
      <text class="state bright middle" x="727" y="184">DONE</text>

      <text class="name" y="303">Worker 2</text>
      <DiagramCell box="96 270 664 56" tone="well" :radius="13" />
      <DiagramCell box="558 274 136 48" tone="light" title="#c91e" code />
      <text class="ink end" x="679" y="303">sends</text>

      <DiagramWire path="118,86 118,156" tip="dot" />
      <text class="small" x="127" y="115">Claim</text>
      <DiagramWire path="172,86 172,156" tip="dot" />
      <DiagramWire path="221,86 221,156" tip="dot" />
      <text class="small" x="231" y="115">Last heartbeat</text>
      <DiagramWire path="228,136 316,136" tip="none" />
      <text class="small middle" x="361" y="140">2 min lease</text>
      <DiagramWire path="406,136 482,136" />
      <DiagramWire path="636,156 636,93" />
      <text class="small bright" x="647" y="125">Another token</text>
      <DiagramWire path="576,274 576,204" tip="dot" />
      <text class="small" x="585" y="243">Claim</text>
      <DiagramWire path="676,274 676,204" tip="dot" />
      <text class="small" x="685" y="243">Settle</text>
      <DiagramWire path="491,2 491,330" lit tip="none" />
    </template>
    <template #narrow>
      <text class="name middle" x="51" y="13">Worker 1</text>
      <text class="name middle" x="164" y="13">The row</text>
      <text class="name middle" x="276" y="13">Worker 2</text>
      <DiagramCell box="0 32 102 524" tone="well" :radius="13" />
      <DiagramCell box="118 32 92 524" tone="well" :radius="13" />
      <DiagramCell box="226 32 100 524" tone="well" :radius="13" />

      <DiagramCell box="4 36 94 102" tone="light" />
      <text class="mono ink middle" x="51" y="91">#a7f2</text>
      <DiagramCell box="4 142 94 196" tone="stall" title="GC pause" center />
      <text class="quiet middle" x="51" y="390">Asleep</text>
      <DiagramCell box="4 436 94 116" tone="graphite" />
      <text class="small middle" x="51" y="474">fence()</text>
      <text class="small middle" x="51" y="491">throws</text>
      <text class="state bright middle" x="51" y="514">LEASE_LOST</text>

      <DiagramCell box="122 36 84 302" tone="graphite" label="RUNNING" title="#a7f2" code center />
      <text class="state quiet middle" x="164" y="371">QUEUED</text>
      <DiagramCell box="122 394 84 108" tone="graphite" label="RUNNING" title="#c91e" code center />
      <DiagramCell box="122 506 84 46" tone="graphite" title="DONE" code center />

      <text class="small quiet middle" x="276" y="222">2 min after</text>
      <text class="small quiet middle" x="276" y="240">the last</text>
      <text class="small quiet middle" x="276" y="258">heartbeat</text>
      <text class="bright end" x="320" y="328">Lease expires</text>
      <DiagramCell box="230 394 92 108" tone="light" />
      <text class="mono ink middle" x="276" y="444">#c91e</text>
      <text class="ink middle" x="276" y="465">sends</text>

      <DiagramWire path="98,50 122,50" tip="dot" />
      <DiagramWire path="98,87 122,87" tip="dot" />
      <DiagramWire path="98,128 122,128" tip="dot" />
      <DiagramWire path="122,482 102,482" />
      <DiagramWire path="230,410 206,410" tip="dot" />
      <DiagramWire path="230,488 206,488" tip="dot" />
      <DiagramWire path="0,340 326,340" lit tip="none" />
    </template>
    White is the worker that owns the task. When the stalled one wakes up, the row holds another
    token: <code>signal</code> aborts, <code>fence()</code> throws, and its send never runs.
  </DiagramFrame>
</template>
