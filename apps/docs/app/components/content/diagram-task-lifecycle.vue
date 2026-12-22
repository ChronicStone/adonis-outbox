<template>
  <DiagramFrame
    label="A worker claims a queued task and runs it. taskDone, taskSkip and taskFail end it as DONE, SKIPPED or FAILED. taskAgain, taskRetry, a thrown error, taskWait and an expired lease queue it again. An operator can cancel a queued task, and requeue one that was skipped, failed or cancelled."
    wide="760 408"
    narrow="326 584"
  >
    <template #wide>
      <DiagramCell box="0 0 104 372" tone="raised" title="QUEUED" center />
      <DiagramCell box="356 0 104 308" tone="solid" title="RUNNING" center />

      <DiagramWire path="104,34 356,34" />
      <text class="mono bright middle" x="230" y="25">FOR UPDATE SKIP LOCKED</text>
      <text class="small quiet middle" x="230" y="52">A worker claims it, new claimToken</text>
      <DiagramWire path="356,94 104,94" />
      <text class="mono bright middle" x="230" y="85">taskAgain({ at })</text>
      <text class="small quiet middle" x="230" y="112">Due at that time, retries back to 0</text>
      <DiagramWire path="356,154 104,154" />
      <text class="mono bright middle" x="230" y="145">taskRetry() or a throw</text>
      <text class="small quiet middle" x="230" y="172">Next step of the ladder, 1 retry spent</text>
      <DiagramWire path="356,214 104,214" />
      <text class="mono bright middle" x="230" y="205">taskWait({ until })</text>
      <text class="small quiet middle" x="230" y="232">Until then or release(), 0 spent</text>
      <DiagramWire path="356,274 104,274" />
      <text class="mono bright middle" x="230" y="265">lease expired</text>
      <text class="small quiet middle" x="230" y="292">Due at once, 1 retry spent</text>

      <DiagramWire path="460,34 604,34" />
      <text class="mono bright middle" x="530" y="25">taskDone()</text>
      <DiagramCell box="604 12 132 44" tone="plain" title="DONE" center />
      <DiagramWire path="460,94 604,94" />
      <text class="mono bright middle" x="530" y="85">taskSkip()</text>
      <DiagramCell box="604 72 132 44" tone="plain" title="SKIPPED" center />
      <DiagramWire path="460,154 604,154" />
      <text class="mono bright middle" x="530" y="145">taskFail()</text>
      <text class="small quiet middle" x="530" y="172">Or no retry left</text>
      <DiagramCell box="604 132 132 44" tone="plain" title="FAILED" center />

      <DiagramWire path="104,344 604,344" dashed />
      <text class="mono bright middle" x="230" y="335">outbox.cancel()</text>
      <DiagramCell box="604 322 132 44" tone="plain" title="CANCELLED" center />
      <DiagramWire path="736,94 752,94 752,120" dashed blunt />
      <DiagramWire path="736,154 752,154 752,180" dashed blunt />
      <DiagramWire path="736,344 752,344 752,370" dashed blunt />
      <DiagramWire path="752,110 752,406 52,406 52,372" dashed />
      <text class="mono bright middle" x="230" y="397">outbox.requeue()</text>
    </template>
    <template #narrow>
      <DiagramCell box="0 0 34 584" tone="raised" />
      <text class="mono bright middle" transform="translate(21 154) rotate(-90)">QUEUED</text>
      <DiagramCell box="292 0 34 492" tone="solid" />
      <text class="mono middle" style="fill: #111" transform="translate(305 154) rotate(90)">
        RUNNING
      </text>

      <DiagramWire path="34,34 292,34" />
      <text class="mono bright middle" x="163" y="25">FOR UPDATE SKIP LOCKED</text>
      <text class="small quiet middle" x="163" y="52">A worker claims it, new claimToken</text>
      <DiagramWire path="292,94 34,94" />
      <text class="mono bright middle" x="163" y="85">taskAgain({ at })</text>
      <text class="small quiet middle" x="163" y="112">Due at that time, retries back to 0</text>
      <DiagramWire path="292,154 34,154" />
      <text class="mono bright middle" x="163" y="145">taskRetry() or a throw</text>
      <text class="small quiet middle" x="163" y="172">Next step of the ladder, 1 retry spent</text>
      <DiagramWire path="292,214 34,214" />
      <text class="mono bright middle" x="163" y="205">taskWait({ until })</text>
      <text class="small quiet middle" x="163" y="232">Until then or release(), 0 spent</text>
      <DiagramWire path="292,274 34,274" />
      <text class="mono bright middle" x="163" y="265">lease expired</text>
      <text class="small quiet middle" x="163" y="292">Due at once, 1 retry spent</text>

      <DiagramWire path="292,352 196,352" />
      <text class="mono bright middle" x="247" y="343">taskDone()</text>
      <DiagramCell box="98 332 98 40" tone="plain" title="DONE" center />
      <DiagramWire path="292,408 196,408" />
      <text class="mono bright middle" x="247" y="399">taskSkip()</text>
      <DiagramCell box="98 388 98 40" tone="plain" title="SKIPPED" center />
      <DiagramWire path="98,408 34,408" dashed />
      <text class="mono middle" x="68" y="399">requeue</text>
      <DiagramWire path="292,464 196,464" />
      <text class="mono bright middle" x="247" y="455">taskFail()</text>
      <text class="small quiet middle" x="247" y="482">Or none left</text>
      <DiagramCell box="98 444 98 40" tone="plain" title="FAILED" center />
      <DiagramWire path="98,464 34,464" dashed />
      <text class="mono middle" x="68" y="455">requeue</text>
      <DiagramCell box="98 520 98 56" tone="plain" title="CANCELLED" center />
      <DiagramWire path="34,536 98,536" dashed />
      <text class="mono middle" x="64" y="527">cancel</text>
      <DiagramWire path="98,562 34,562" dashed />
      <text class="mono middle" x="68" y="578">requeue</text>
    </template>
    Solid lines are worker transitions; dashed lines are operator actions.
  </DiagramFrame>
</template>
