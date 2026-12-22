<template>
  <DiagramFrame
    label="While the worker of the sites lane is online, it runs site.build and the main lane leaves that kind to it. When it dies, its row goes stale after 60 seconds and main takes site.build over. Below, two builds with the serial key site:42 run one after the other, while a build with the key site:77 runs at the same time."
    wide="760 468"
    narrow="326 566"
  >
    <template #wide>
      <text class="heading" y="13">Failover</text>
      <text class="bright" x="506" y="13">main takes over</text>
      <text class="mono bright" y="67">sites</text>
      <DiagramCell box="96 34 664 56" tone="well" :radius="13" />
      <DiagramCell box="100 38 226 48" tone="light" title="site.build" />
      <DiagramCell box="330 38 159 48" tone="stall" title="Silent for 60 s" center />
      <text class="quiet" x="512" y="67">Offline</text>
      <text class="mono bright" y="135">main</text>
      <DiagramCell box="96 102 664 56" tone="well" :radius="13" />
      <text class="quiet" x="115" y="135">Leaves site.build to sites</text>
      <DiagramCell box="497 106 259 48" tone="light" title="site.build" />
      <DiagramCell box="96 170 664 56" tone="well" :radius="13" />
      <DiagramCell box="100 174 656 48" tone="graphite" title="Every other kind" />
      <DiagramWire path="493,0 493,164" lit tip="none" />

      <text class="heading" y="291">Serial keys</text>
      <text class="end" x="760" y="291">One running task per key</text>
      <text class="mono bright" y="345">site:42</text>
      <DiagramCell box="96 312 664 56" tone="well" :radius="13" />
      <DiagramCell box="100 316 300 48" tone="light" title="First build" state="RUNNING" />
      <DiagramCell box="404 316 270 48" tone="light" title="Second build" state="RUNNING" />
      <text class="small" x="196" y="390">The second one waits its turn</text>
      <DiagramWire path="186,386 186,364" tip="dot" />
      <DiagramWire path="377,386 418,386 418,371" />
      <text class="mono bright" y="445">site:77</text>
      <DiagramCell box="96 412 664 56" tone="well" :radius="13" />
      <DiagramCell
        box="100 416 400 48"
        tone="light"
        title="Another site, in parallel"
        state="RUNNING"
      />
    </template>
    <template #narrow>
      <text class="heading" y="13">Failover</text>
      <text class="mono bright" y="49">sites</text>
      <text class="bright" x="214" y="49">main takes over</text>
      <DiagramCell box="0 62 326 56" tone="well" :radius="13" />
      <DiagramCell box="4 66 112 48" tone="light" title="site.build" />
      <DiagramCell box="120 66 78 48" tone="stall" title="60 s" center />
      <text class="quiet" x="221" y="95">Offline</text>
      <text class="mono bright" y="146">main</text>
      <DiagramCell box="0 158 326 56" tone="well" :radius="13" />
      <text class="quiet" x="19" y="191">Leaves it to sites</text>
      <DiagramCell box="206 162 116 48" tone="light" title="site.build" />
      <DiagramCell box="0 222 326 56" tone="well" :radius="13" />
      <DiagramCell box="4 226 318 48" tone="graphite" title="Every other kind" />
      <DiagramWire path="202,36 202,218" lit tip="none" />

      <text class="heading" y="335">Serial keys</text>
      <text class="end" x="326" y="335">One running task per key</text>
      <text class="mono bright" y="371">site:42</text>
      <DiagramCell box="0 384 326 56" tone="well" :radius="13" />
      <DiagramCell box="4 388 150 48" tone="light" title="First build" />
      <DiagramCell box="158 388 164 48" tone="light" title="Second build" />
      <DiagramWire path="50,458 50,436" tip="dot" />
      <text class="small" x="60" y="462">It waits its turn</text>
      <DiagramWire path="158,458 176,458 176,443" />
      <text class="mono bright" y="498">site:77</text>
      <DiagramCell box="0 510 326 56" tone="well" :radius="13" />
      <DiagramCell box="4 514 240 48" tone="light" title="Another site, in parallel" />
    </template>
    <code>deferWhenOnline</code> reads who shows up in the worker table. A partial unique index lets
    one running task per key through.
  </DiagramFrame>
</template>
