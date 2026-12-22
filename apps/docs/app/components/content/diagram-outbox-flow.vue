<template>
  <DiagramFrame
    label="With a separate queue, the invoice commits, the process dies before the push, and the queue never gets the job. With adonis-outbox, the invoice and its task commit in one Postgres transaction, a worker is notified, claims the task and finishes it."
    wide="760 370"
    narrow="326 716"
  >
    <template #wide>
      <text class="title" y="13">A separate queue</text>
      <text class="end" x="760" y="13">The invoice is saved. The job is lost.</text>
      <DiagramCommit box="0 30 300 98" end="COMMIT" />
      <DiagramCell
        box="12 64 276 52"
        tone="raised"
        title="invoices"
        note="INV-2041"
        meta="1,280.00 EUR"
      />
      <DiagramWire path="288,90 372,90" />
      <DiagramCell box="372 64 188 52" tone="hatched" title="process dies" />
      <DiagramWire path="560,90 628,90" dashed />
      <DiagramCell box="628 64 132 52" tone="empty" title="queue" note="No job" center />

      <path class="hair" d="M0 160.500H760" />

      <text class="title" y="197">adonis-outbox</text>
      <text class="end" x="760" y="197">Both rows commit, or neither does.</text>
      <DiagramCommit box="0 214 300 156" end="COMMIT" />
      <DiagramCell
        box="12 248 276 58"
        tone="raised"
        locked
        round="top"
        title="invoices"
        note="INV-2041"
        meta="1,280.00 EUR"
      />
      <DiagramCell
        box="12 306 276 52"
        tone="solid"
        round="bottom"
        title="outbox_task"
        note="invoice.send"
        meta="QUEUED"
        :tails="3"
      />
      <DiagramWire path="288,332 372,332" />
      <text class="mono middle" x="334" y="320">NOTIFY</text>
      <DiagramCell
        box="372 306 188 52"
        tone="plain"
        center
        title="FOR UPDATE SKIP LOCKED"
        note="A worker claims it"
      />
      <DiagramWire path="560,332 628,332" />
      <DiagramCell box="628 306 132 52" tone="solid" title="DONE" center />
    </template>
    <template #narrow>
      <text class="title" y="13">A separate queue</text>
      <text y="35">The invoice is saved. The job is lost.</text>
      <DiagramCommit box="0 50 326 98" end="COMMIT" />
      <DiagramCell
        box="12 84 302 52"
        tone="raised"
        title="invoices"
        note="INV-2041"
        meta="1,280.00 EUR"
      />
      <DiagramWire path="163,136 163,176" />
      <DiagramCell box="63 176 200 44" tone="hatched" title="process dies" />
      <DiagramWire path="163,220 163,248" dashed />
      <DiagramCell box="63 248 200 48" tone="empty" title="queue" note="No job" center />

      <path class="hair" d="M0 328.500H326" />

      <text class="title" y="369">adonis-outbox</text>
      <text y="391">Both rows commit, or neither does.</text>
      <DiagramCommit box="0 406 326 156" end="COMMIT" />
      <DiagramCell
        box="12 440 302 58"
        tone="raised"
        locked
        round="top"
        title="invoices"
        note="INV-2041"
        meta="1,280.00 EUR"
      />
      <DiagramCell
        box="12 498 302 52"
        tone="solid"
        round="bottom"
        title="outbox_task"
        note="invoice.send"
        meta="QUEUED"
        :tails="3"
      />
      <DiagramWire path="163,550 163,596" />
      <text class="mono" x="175" y="583">NOTIFY</text>
      <DiagramCell
        box="63 596 200 52"
        tone="plain"
        center
        title="FOR UPDATE SKIP LOCKED"
        note="A worker claims it"
      />
      <DiagramWire path="163,648 163,676" />
      <DiagramCell box="63 676 200 40" tone="solid" title="DONE" center />
    </template>
    Two systems leave a gap that a crash can fall into. One transaction has no gap.
  </DiagramFrame>
</template>
