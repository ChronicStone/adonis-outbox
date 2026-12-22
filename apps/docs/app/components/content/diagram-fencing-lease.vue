<template>
  <DiagramFrame
    label="Worker 1 claims a task with token a7f2, sends two heartbeats, then stalls. Two minutes after the last heartbeat its lease expires and the task is queued again. Worker 2 claims it with token c91e, sends the e-mail and settles it as DONE. When worker 1 wakes up, its fence finds another token and throws E_TASK_LEASE_LOST, so it sends nothing."
    wide="760 336"
    narrow="326 563"
  >
    <template #wide>
      <path
        class="measure"
        d="M96 22.500H760M96.500 22V28M162.500 22V26M228.500 22V28M294.500 22V26M360.500 22V28M426.500 22V26M558.500 22V26M624.500 22V28M690.500 22V26"
      />
      <text class="mono quiet" x="96" y="11">0 min</text>
      <text class="mono quiet middle" x="228" y="11">1</text>
      <text class="mono quiet middle" x="360" y="11">2</text>
      <text class="mono bright middle" x="492" y="11">3</text>
      <text class="mono quiet middle" x="624" y="11">4</text>
      <path class="moment" d="M492.500 18V314" />
      <text class="bright" x="502" y="47">Lease expires</text>

      <text class="title" y="87">Worker 1</text>
      <DiagramCell box="96 60 132 44" tone="solid" round="left" title="holds #a7f2" />
      <DiagramCell box="228 60 264 44" tone="hatched" round="none" title="GC pause, no heartbeat" />
      <DiagramCell
        box="492 60 120 44"
        tone="empty"
        round="none"
        open="left right"
        title="frozen"
        center
      />
      <text class="mono bright" x="612" y="47">await fence()</text>
      <DiagramCell
        box="612 60 148 44"
        tone="plain"
        round="right"
        title="E_TASK_LEASE_LOST"
        center
      />

      <DiagramWire path="104.5,104 104.5,156" />
      <text class="small" x="114" y="126">claim</text>
      <DiagramWire path="162.5,104 162.5,156" />
      <text class="small" x="172" y="126">+30 s</text>
      <DiagramWire path="228.5,104 228.5,156" />
      <text class="small" x="237" y="126">+60 s</text>
      <path class="measure" d="M229 142.500H312M408 142.500H492" />
      <text class="small middle" x="360" y="146">2 min of lease</text>
      <DiagramWire path="650.5,156 650.5,104" />
      <text class="small" x="660" y="134">another token</text>

      <text class="mono bright" y="182">outbox_task</text>
      <DiagramCell
        box="96 156 396 44"
        tone="raised"
        round="left"
        title="RUNNING"
        meta="claim_token #a7f2"
      />
      <DiagramCell
        box="492 156 66 44"
        tone="empty"
        round="none"
        open="left right"
        title="QUEUED"
        center
      />
      <DiagramCell box="558 156 143 44" tone="raised" round="none" title="RUNNING #c91e" center />
      <DiagramCell box="701 156 59 44" tone="raised" round="right" title="DONE" center />

      <DiagramWire path="566.5,252 566.5,200" />
      <text class="small" x="576" y="230">claim</text>
      <DiagramWire path="624.5,252 624.5,200" />
      <text class="small" x="634" y="230">+30 s</text>
      <DiagramWire path="693.5,252 693.5,200" />
      <text class="small" x="703" y="230">settle</text>

      <text class="title" y="279">Worker 2</text>
      <DiagramCell box="558 252 143 44" tone="solid" title="holds #c91e" />
      <path d="M668.500 288V296" stroke="#111" />
      <path class="measure" d="M668.500 296V312" />
      <text class="mono bright middle" x="668" y="328">mailer.send()</text>
      <text class="small" x="96" y="270">A settle only writes while the token matches:</text>
      <text class="mono bright" x="96" y="290">WHERE id = … AND claim_token = '#c91e'</text>
    </template>
    <template #narrow>
      <text class="title middle" x="50" y="13">Worker 1</text>
      <text class="mono bright middle" x="163" y="13">outbox_task</text>
      <text class="title middle" x="276" y="13">Worker 2</text>

      <path class="moment" d="M0 340.500H326" />
      <text class="bright" x="240" y="332">Lease expires</text>

      <DiagramCell box="0 34 100 102" tone="solid" round="top" />
      <text class="mono" style="fill: #111" x="11" y="58">holds #a7f2</text>
      <text class="small ink" x="11" y="90">+30 s</text>
      <text class="small ink" x="11" y="126">+60 s</text>
      <DiagramWire path="100,54 120,54" />
      <DiagramWire path="100,86 120,86" />
      <DiagramWire path="100,122 120,122" />
      <DiagramCell box="0 136 100 204" tone="hatched" round="none" title="GC pause" />
      <DiagramCell
        box="0 341 100 102"
        tone="empty"
        round="none"
        open="top bottom"
        title="frozen"
        center
      />
      <DiagramCell box="0 443 100 76" tone="plain" round="bottom" />
      <text class="mono middle" x="50" y="466">fence()</text>
      <text class="mono bright middle" x="50" y="486">E_TASK_</text>
      <text class="mono bright middle" x="50" y="502">LEASE_LOST</text>
      <DiagramWire path="120,481 100,481" />

      <path class="measure" d="M224 122.500H240M232.500 122V340" />
      <text class="small" x="244" y="226">2 min</text>
      <text class="small" x="244" y="243">of lease</text>

      <DiagramCell
        box="120 34 86 306"
        tone="raised"
        round="top"
        title="RUNNING"
        note="#a7f2"
        center
      />
      <DiagramCell
        box="120 341 86 52"
        tone="empty"
        round="none"
        open="top bottom"
        title="QUEUED"
        center
      />
      <DiagramCell
        box="120 393 86 126"
        tone="raised"
        round="none"
        title="RUNNING"
        note="#c91e"
        center
      />
      <DiagramCell box="120 519 86 44" tone="raised" round="bottom" title="DONE" center />

      <DiagramCell box="226 393 100 126" tone="solid" />
      <text class="mono" style="fill: #111" x="237" y="417">holds #c91e</text>
      <text class="mono" style="fill: #111" x="237" y="466">send()</text>
      <DiagramWire path="226,413 206,413" />
      <DiagramWire path="226,503 206,503" />
      <text class="small ink" x="237" y="507">settles</text>
    </template>
    White is the worker that owns the task. When the stalled one wakes up, the row holds another
    token: <code>signal</code> aborts, <code>fence()</code> throws, and its send never runs.
  </DiagramFrame>
</template>
