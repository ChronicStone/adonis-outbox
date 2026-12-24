<template>
  <DiagramFrame
    label="With a separate queue, the server can crash after saving an invoice but before queueing its email. With an outbox, Postgres commits both rows together and a worker can send the email later."
    wide="760 424"
    narrow="326 744"
  >
    <template #wide>
      <text class="heading" y="13">With a separate queue</text>
      <text class="end" x="760" y="13">The invoice is saved, the job is lost</text>
      <DiagramBody box="0 34 340 126" name="POSTGRES · TX" end="COMMIT" />
      <DiagramCell box="17 51 306 68" tone="graphite" label="invoices" title="INV-2041" large />
      <DiagramWire path="340,85 438,85" tip="none" />
      <path class="broken" d="M446 80l10 10M456 80l-10 10" />
      <text class="middle bright" x="451" y="62">The process dies</text>
      <DiagramWire path="466,85 552,85" faint />
      <DiagramCell box="560 51 200 68" tone="well" label="Queue" title="Empty" large />

      <text class="heading" y="213">With adonis-outbox</text>
      <text class="end" x="760" y="213">Both rows commit, or neither does</text>
      <DiagramBody box="0 230 340 194" name="POSTGRES · TX" end="COMMIT" />
      <DiagramCell
        box="17 247 306 71"
        tone="graphite"
        locked
        label="invoices"
        title="INV-2041"
        large
      />
      <DiagramCell
        box="17 318 306 65"
        tone="light"
        label="outbox_task"
        title="invoice.send"
        state="QUEUED"
        large
        :tails="3"
      />
      <DiagramCell box="448 304 312 92" tone="graphite" :radius="16" />
      <DiagramWire path="340,350 476,350" lit tip="none" />
      <text class="state middle" x="394" y="336">NOTIFY</text>
      <circle class="port" cx="498" cy="350" r="22" />
      <circle class="core" cx="498" cy="350" r="5" />
      <text x="536" y="341">Worker</text>
      <text class="name" x="536" y="363">Claims and runs it</text>
      <DiagramCell box="684 335 60 30" tone="light" title="DONE" code center :radius="8" />
    </template>
    <template #narrow>
      <text class="heading" y="13">With a separate queue</text>
      <text y="35">The invoice is saved, the job is lost</text>
      <DiagramBody box="0 54 326 126" name="POSTGRES · TX" end="COMMIT" />
      <DiagramCell box="17 71 292 68" tone="graphite" label="invoices" title="INV-2041" large />
      <DiagramWire path="44,180 44,212" tip="none" />
      <path class="broken" d="M39 220l10 10M49 220l-10 10" />
      <text class="bright" x="64" y="230">The process dies</text>
      <DiagramWire path="44,240 44,270" faint />
      <DiagramCell box="0 278 326 60" tone="well" label="Queue" title="Empty" large />

      <text class="heading" y="393">With adonis-outbox</text>
      <text y="415">Both rows commit, or neither does</text>
      <DiagramBody box="0 434 326 194" name="POSTGRES · TX" end="COMMIT" />
      <DiagramCell
        box="17 451 292 71"
        tone="graphite"
        locked
        label="invoices"
        title="INV-2041"
        large
      />
      <DiagramCell
        box="17 522 292 65"
        tone="light"
        label="outbox_task"
        title="invoice.send"
        state="QUEUED"
        large
        :tails="3"
      />
      <DiagramCell box="0 664 326 80" tone="graphite" :radius="16" />
      <DiagramWire path="44,628 44,682" lit tip="none" />
      <text class="state" x="58" y="650">NOTIFY</text>
      <circle class="port" cx="44" cy="704" r="22" />
      <circle class="core" cx="44" cy="704" r="5" />
      <text x="82" y="695">Worker</text>
      <text class="name" x="82" y="717">Claims and runs it</text>
      <DiagramCell box="250 689 60 30" tone="light" title="DONE" code center :radius="8" />
    </template>
    If the server crashes after commit, a worker can still find the email task in Postgres. If the
    transaction rolls back, neither row exists.
  </DiagramFrame>
</template>

<style scoped>
.broken {
  stroke: #fff;
  stroke-width: 1.5;
  stroke-linecap: round;
}

.port {
  fill: #2a2a2a;
  stroke: rgba(255, 255, 255, 0.45);
  stroke-width: 1.25;
}

.core {
  fill: #fff;
}
</style>
