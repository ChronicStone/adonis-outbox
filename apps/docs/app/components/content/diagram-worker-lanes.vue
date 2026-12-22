<template>
  <DiagramFrame
    label="While the worker of the sites lane is online, it runs site.build and the main lane leaves that kind to it. When it dies, its row goes stale after 60 seconds and main takes site.build over. Below, two tasks with the serial key site:42 run one after the other, while a task with the key site:77 runs at the same time."
    wide="760 448"
    narrow="326 560"
  >
    <template #wide>
      <text class="title" y="13">Failover</text>
      <text x="340" y="13">The builder dies</text>
      <path class="moment" d="M500.500 0V204" />
      <text class="bright" x="512" y="13">main takes over</text>
      <text class="mono bright" y="59">sites</text>
      <DiagramCell
        box="96 34 244 42"
        tone="solid"
        round="left"
        title="site.build"
        meta="concurrency: 1"
      />
      <DiagramCell box="340 34 160 42" tone="hatched" round="none" title="stale in 60 s" />
      <DiagramCell box="501 34 259 42" tone="empty" round="right" open="left" title="offline" />
      <text class="mono bright" y="117">main</text>
      <DiagramCell box="96 92 664 42" tone="raised" title="every other kind" />
      <DiagramCell
        box="96 146 404 42"
        tone="empty"
        round="left"
        open="right"
        title="site.build, left to sites"
        meta="deferWhenOnline"
      />
      <DiagramCell box="501 146 259 42" tone="solid" round="right" title="site.build" />

      <path class="hair" d="M0 230.500H760" />

      <text class="title" y="267">Serial keys</text>
      <text class="end" x="760" y="267"
        >One RUNNING row per serialKey, by a partial unique index.</text
      >
      <path class="moment" d="M430.500 288V396" />
      <text class="bright" x="442" y="300">The first one ends</text>
      <text class="mono bright" y="336">site:42</text>
      <DiagramCell box="96 312 334 40" tone="solid" title="task 1" meta="RUNNING" />
      <DiagramCell
        box="96 356 334 40"
        tone="empty"
        round="left"
        open="right"
        title="task 2"
        meta="QUEUED"
      />
      <DiagramCell box="431 356 250 40" tone="solid" round="right" title="task 2" meta="RUNNING" />
      <text class="mono bright" y="432">site:77</text>
      <DiagramCell box="96 408 420 40" tone="solid" title="task 3" meta="RUNNING" />
    </template>
    <template #narrow>
      <text class="title" y="13">Failover</text>
      <text class="mono bright" y="51">sites</text>
      <path class="moment" d="M196.500 36V206" />
      <text class="bright" x="206" y="51">main takes over</text>
      <DiagramCell box="0 64 110 40" tone="solid" round="left" title="site.build" />
      <DiagramCell box="110 64 86 40" tone="hatched" round="none" title="60 s" />
      <DiagramCell box="197 64 129 40" tone="empty" round="right" open="left" title="offline" />
      <text class="mono bright" y="131">main</text>
      <DiagramCell
        box="0 144 196 40"
        tone="empty"
        round="left"
        open="right"
        title="left to sites"
      />
      <DiagramCell box="197 144 129 40" tone="solid" round="right" title="site.build" />
      <DiagramCell box="0 192 326 40" tone="raised" title="every other kind" />

      <path class="hair" d="M0 264.500H326" />

      <text class="title" y="305">Serial keys</text>
      <text y="327">One RUNNING row per serialKey, by a</text>
      <text y="346">partial unique index.</text>
      <text class="mono bright" y="385">site:42</text>
      <path class="moment" d="M170.500 370V480" />
      <text class="bright" x="180" y="385">The first one ends</text>
      <DiagramCell box="0 396 170 40" tone="solid" title="task 1" meta="RUNNING" />
      <DiagramCell
        box="0 440 170 40"
        tone="empty"
        round="left"
        open="right"
        title="task 2"
        meta="QUEUED"
      />
      <DiagramCell box="171 440 155 40" tone="solid" round="right" title="task 2" meta="RUNNING" />
      <text class="mono bright" y="509">site:77</text>
      <DiagramCell box="0 520 220 40" tone="solid" title="task 3" meta="RUNNING" />
    </template>
    A lane stays online while its worker refreshes its heartbeat. Tasks sharing a
    <code>serialKey</code> run one at a time without blocking other keys.
  </DiagramFrame>
</template>
