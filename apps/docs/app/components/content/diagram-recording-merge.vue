<template>
  <DiagramFrame
    label="While a task is queued, recording the same kind and key again updates its payload, keeps the earlier runAt and returns created: false. While it is running, the record marks the row dirty: whatever the run returns, the task is queued again and runs once more with the new payload."
    wide="760 420"
    narrow="326 590"
  >
    <template #wide>
      <text class="title" y="13">While it is queued</text>
      <text class="end" x="760" y="13">The second record updates the row.</text>
      <text class="mono bright" x="0" y="52">recordIn(tx, …)</text>
      <text class="mono quiet" x="0" y="70">created: true</text>
      <DiagramWire path="8.5,80 8.5,104" />
      <text class="mono bright" x="300" y="52">recordIn(tx, …)</text>
      <text class="mono quiet" x="300" y="70">created: false</text>
      <DiagramWire path="308.5,80 308.5,104" />
      <DiagramCell
        box="0 106 300 52"
        tone="raised"
        round="left"
        title="payload v1"
        note="runAt 18:00"
        meta="QUEUED"
      />
      <DiagramCell
        box="299 106 461 52"
        tone="raised"
        round="right"
        title="payload v2"
        note="runAt 09:00, the earlier one"
        meta="QUEUED"
      />
      <path class="measure" d="M.5 169V177M.5 173H338M422 173H759.500M759.500 169V177" />
      <text class="small middle" x="380" y="177">one live row</text>

      <path class="hair" d="M0 210.500H760" />

      <text class="title" y="247">While it is running</text>
      <text class="end" x="760" y="247">The second record makes it run once more.</text>
      <text class="mono bright" x="200" y="286">recordIn(tx, …)</text>
      <text class="mono quiet" x="200" y="304">created: false</text>
      <DiagramWire path="208.5,314 208.5,338" />
      <path class="moment" d="M440.500 274V398" />
      <text class="mono bright" x="452" y="286">taskDone() or taskFail()</text>
      <text class="small quiet" x="452" y="304">Any outcome queues it again</text>
      <DiagramCell box="0 340 440 52" tone="solid" round="left" title="payload v1" note="RUNNING" />
      <path d="M208.500 340V392" stroke="#111" stroke-dasharray="3 3" />
      <text class="mono ink" x="222" y="370">dirty: true</text>
      <DiagramCell box="441 340 109 52" tone="raised" round="none" title="QUEUED" center />
      <DiagramCell
        box="550 340 210 52"
        tone="solid"
        round="right"
        title="payload v2"
        note="RUNNING"
      />
      <path class="measure" d="M.5 403V411M.5 407H338M422 407H759.500M759.500 403V411" />
      <text class="small middle" x="380" y="411">one live row</text>
    </template>
    <template #narrow>
      <text class="title" y="13">While it is queued</text>
      <text y="35">The second record updates the row.</text>
      <DiagramCell
        box="0 54 140 76"
        tone="raised"
        round="top"
        title="payload v1"
        note="runAt 18:00"
      />
      <DiagramCell
        box="0 129 140 76"
        tone="raised"
        round="bottom"
        title="payload v2"
        note="runAt 09:00"
      />
      <DiagramWire path="170,68 144,68" />
      <text class="mono bright" x="178" y="72">recordIn(tx, …)</text>
      <text class="mono quiet" x="178" y="90">created: true</text>
      <DiagramWire path="170,143 144,143" />
      <text class="mono bright" x="178" y="147">recordIn(tx, …)</text>
      <text class="mono quiet" x="178" y="165">created: false</text>

      <path class="hair" d="M0 238.500H326" />

      <text class="title" y="279">While it is running</text>
      <text y="301">The second record makes it run once more.</text>
      <DiagramCell box="0 320 140 134" tone="solid" round="top" />
      <text class="mono" fill="#111" x="14" y="346" style="fill: #111">payload v1</text>
      <text class="small ink" x="14" y="364">RUNNING</text>
      <path d="M0 388.500H140" stroke="#111" stroke-dasharray="3 3" />
      <text class="mono ink" x="14" y="412">dirty: true</text>
      <DiagramWire path="170,388.500 144,388.500" />
      <text class="mono bright" x="178" y="392">recordIn(tx, …)</text>
      <text class="mono quiet" x="178" y="410">created: false</text>
      <path class="moment" d="M0 454.500H326" />
      <text class="small quiet" x="152" y="474">Any outcome queues it again,</text>
      <text class="small quiet" x="152" y="492">even <tspan class="mono">taskFail()</tspan></text>
      <DiagramCell box="0 455 140 50" tone="raised" round="none" title="QUEUED" />
      <DiagramCell
        box="0 505 140 85"
        tone="solid"
        round="bottom"
        title="payload v2"
        note="RUNNING"
      />
    </template>
    Both records name <code>invoice.send</code> and <code>INV-2041</code>. One open task holds that
    kind and key.
  </DiagramFrame>
</template>
