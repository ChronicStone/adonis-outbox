<template>
  <DiagramFrame
    label="While a task is queued, recording the same kind and key again updates its payload, keeps the earlier runAt and returns created: false. While it is running, the record marks the row dirty: whatever the run returns, the task is queued again and runs once more with the new payload."
    wide="760 382"
    narrow="326 566"
  >
    <template #wide>
      <text class="heading" y="13">While it is queued</text>
      <text class="end" x="760" y="13">The second record updates the row</text>
      <text class="mono bright" x="19" y="56">recordIn(tx, …)</text>
      <text class="mono quiet" x="19" y="75">created: true</text>
      <text class="mono bright" x="319" y="56">recordIn(tx, …)</text>
      <text class="mono quiet" x="319" y="75">created: false</text>
      <DiagramCell box="0 96 760 68" tone="well" :radius="13" />
      <DiagramCell box="4 100 296 60" tone="graphite" label="Runs at 18:00" title="Payload 1" />
      <DiagramCell
        box="304 100 452 60"
        tone="graphite"
        label="Runs at 09:00, the earlier of the two"
        title="Payload 2"
        state="QUEUED"
      />
      <DiagramWire path="22,84 22,100" tip="dot" />
      <DiagramWire path="322,84 322,100" tip="dot" />

      <text class="heading" y="227">While it is running</text>
      <text class="end" x="760" y="227">The second record makes it run again</text>
      <text class="mono bright" x="219" y="270">recordIn(tx, …)</text>
      <text class="mono quiet" x="219" y="289">created: false</text>
      <text class="mono bright" x="452" y="270">taskDone() or taskFail()</text>
      <text class="small quiet" x="452" y="289">Any outcome queues it again</text>
      <DiagramCell box="0 310 760 68" tone="well" :radius="13" />
      <DiagramCell box="4 314 430 60" tone="light" label="Running" title="Payload 1" />
      <text class="mono ink" x="234" y="348">dirty: true</text>
      <circle class="ink" cx="222" cy="344" r="2.500" />
      <DiagramCell box="442 314 104 60" tone="graphite" title="QUEUED" code center />
      <DiagramCell box="550 314 206 60" tone="light" label="Running" title="Payload 2" />
      <DiagramWire path="222,298 222,314" tip="dot" />
      <DiagramWire path="438,258 438,382" lit tip="none" />
    </template>
    <template #narrow>
      <text class="heading" y="13">While it is queued</text>
      <text y="35">The second record updates the row</text>
      <DiagramCell box="0 54 156 148" tone="well" :radius="13" />
      <DiagramCell box="4 58 148 68" tone="graphite" label="Runs at 18:00" title="Payload 1" />
      <DiagramCell box="4 130 148 68" tone="graphite" label="Runs at 09:00" title="Payload 2" />
      <DiagramWire path="174,84 152,84" tip="dot" />
      <text class="mono bright" x="184" y="88">recordIn(tx, …)</text>
      <text class="mono quiet" x="184" y="106">created: true</text>
      <DiagramWire path="174,156 152,156" tip="dot" />
      <text class="mono bright" x="184" y="160">recordIn(tx, …)</text>
      <text class="mono quiet" x="184" y="178">created: false</text>

      <text class="heading" y="257">While it is running</text>
      <text y="279">The second record makes it run again</text>
      <DiagramCell box="0 298 156 268" tone="well" :radius="13" />
      <DiagramCell box="4 302 148 132" tone="light" />
      <text class="small" style="fill: #5e5e5e" x="19" y="328">Running</text>
      <text class="name ink" x="19" y="347">Payload 1</text>
      <circle class="ink" cx="22" cy="396" r="2.500" />
      <text class="mono ink" x="33" y="400">dirty: true</text>
      <DiagramWire path="174,396 152,396" tip="dot" />
      <text class="mono bright" x="184" y="400">recordIn(tx, …)</text>
      <text class="mono quiet" x="184" y="418">created: false</text>
      <DiagramWire path="0,438 326,438" lit tip="none" />
      <text class="small quiet" x="176" y="462">Any outcome, even a</text>
      <text class="small quiet" x="176" y="480">failure, queues it again</text>
      <DiagramCell box="4 442 148 48" tone="graphite" title="QUEUED" code />
      <DiagramCell box="4 494 148 68" tone="light" label="Running" title="Payload 2" />
    </template>
    Both records name <code>invoice.send</code> and <code>INV-2041</code>. One open task holds that
    kind and key.
  </DiagramFrame>
</template>
