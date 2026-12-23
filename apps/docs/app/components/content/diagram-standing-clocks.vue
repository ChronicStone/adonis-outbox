<template>
  <DiagramFrame
    label="The row of invoice.remind runs on Saturday 27 March at 09:00 in Paris, which is UTC+1. taskDone queues the same row again for Sunday. During the night the clocks go forward from 02:00 to 03:00 and Paris becomes UTC+2. The row runs on Sunday 28 March at 09:00 in Paris, 23 hours later: 08:00 UTC the first day, 07:00 UTC the second."
    wide="760 250"
    narrow="326 484"
  >
    <template #wide>
      <path class="grid" d="M170.500 46V228M653.500 46V228" />
      <text class="small" x="170" y="11">Sat 27 Mar</text>
      <text class="hour" x="169" y="35">09:00</text>
      <text class="small bright middle" x="527" y="11">Clocks go forward</text>
      <text class="mono middle" x="527" y="31">02:00 → 03:00</text>
      <text class="small" x="653" y="11">Sun 28 Mar</text>
      <text class="hour" x="652" y="35">09:00</text>

      <text class="name" y="85">Paris</text>
      <DiagramCell box="96 52 664 56" tone="well" :radius="13" />
      <DiagramCell box="100 56 423 48" tone="graphite" title="UTC+1" code />
      <DiagramCell box="531 56 225 48" tone="graphite" title="UTC+2" code />
      <DiagramWire path="527,42 527,118" lit tip="none" />

      <text class="name" y="161">The row</text>
      <DiagramCell box="96 128 664 56" tone="well" :radius="13" />
      <DiagramCell box="100 132 66 48" tone="graphite" />
      <text class="state middle" x="133" y="160">QUEUED</text>
      <DiagramCell box="170 132 72 48" tone="light" title="Runs" center />
      <DiagramCell
        box="246 132 403 48"
        tone="graphite"
        title="Queued for Sunday, 09:00"
        state="SAME ROW"
      />
      <DiagramCell box="653 132 72 48" tone="light" title="Runs" center />
      <DiagramCell box="729 132 27 48" tone="graphite" :radius="8" />
      <DiagramWire path="234,206 234,180" tip="dot" />
      <text class="mono bright" x="246" y="209">taskDone()</text>
      <text class="small" x="326" y="209">queues it again, in the same commit</text>

      <text class="name" y="248">UTC</text>
      <text class="mono bright" x="170" y="247">08:00</text>
      <DiagramWire path="222,243 368,243" tip="none" />
      <text class="small middle" x="411" y="247">23 h later</text>
      <DiagramWire path="454,243 643,243" />
      <text class="mono bright" x="653" y="247">07:00</text>
    </template>
    <template #narrow>
      <text class="name middle" x="160" y="13">Paris</text>
      <text class="name middle" x="271" y="13">The row</text>
      <DiagramCell box="114 30 92 454" tone="well" :radius="13" />
      <DiagramCell box="216 30 110 454" tone="well" :radius="13" />

      <DiagramCell box="118 34 84 261" tone="graphite" title="UTC+1" code center />
      <DiagramCell box="118 303 84 177" tone="graphite" title="UTC+2" code center />

      <DiagramCell box="220 34 102 42" tone="graphite" />
      <text class="state middle" x="271" y="59">QUEUED</text>
      <DiagramCell box="220 80 102 68" tone="light" title="Runs" center />
      <DiagramCell box="220 152 102 220" tone="graphite" />
      <text class="mono bright middle" x="271" y="240">taskDone()</text>
      <text class="small middle" x="271" y="262">queues the</text>
      <text class="small middle" x="271" y="279">same row for</text>
      <text class="small middle" x="271" y="296">Sunday, 09:00</text>
      <DiagramCell box="220 376 102 68" tone="light" title="Runs" center />
      <DiagramCell box="220 448 102 32" tone="graphite" />

      <text class="small" y="92">Sat 27 Mar</text>
      <text class="hour" x="-1" y="117">09:00</text>
      <text class="mono quiet" y="138">08:00 UTC</text>
      <DiagramWire path="4,154 4,366" />
      <text class="small" x="18" y="222">23 h later</text>
      <text class="small bright" x="18" y="296">Clocks jump</text>
      <text class="small bright" x="18" y="313">to 03:00</text>
      <text class="small" y="388">Sun 28 Mar</text>
      <text class="hour" x="-1" y="413">09:00</text>
      <text class="mono quiet" y="434">07:00 UTC</text>
      <DiagramWire path="106,299 210,299" lit tip="none" />
    </template>
    <code>dailyAt: '09:00'</code> in <code>Europe/Paris</code> stays 09:00 in Paris. The next run is
    a row in Postgres, not a line in a crontab.
  </DiagramFrame>
</template>

<style scoped>
.hour {
  font-size: 21px;
  font-weight: 500;
  letter-spacing: -0.035em;
  fill: #f2f2f2;
}
</style>
