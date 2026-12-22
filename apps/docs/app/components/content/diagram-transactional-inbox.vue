<template>
  <DiagramFrame
    label="The first delivery of evt_3Nf8 writes its id in outbox_inbox, marks the invoice as paid and records the task that sends the receipt, in one transaction, then answers 204. The second delivery finds the id already filed, runs nothing, returns duplicate: true and answers 204 too."
    wide="760 474"
    narrow="326 784"
  >
    <template #wide>
      <text class="title" y="13">First delivery</text>
      <text class="end" x="760" y="13">Three writes, one commit.</text>
      <DiagramCell box="0 64 120 52" tone="plain" title="evt_3Nf8" note="Stripe" center />
      <DiagramWire path="120,90 176,90" />
      <DiagramCommit box="164 30 456 182" end="COMMIT" />
      <DiagramCell
        box="176 64 432 46"
        tone="solid"
        round="top"
        title="outbox_inbox"
        meta="stripe, evt_3Nf8"
      />
      <DiagramCell
        box="176 110 432 46"
        tone="raised"
        round="none"
        :tails="3"
        title="invoices"
        meta="paid"
      />
      <DiagramCell
        box="176 156 432 44"
        tone="solid"
        round="bottom"
        :tails="3"
        title="outbox_task"
        meta="receipt.send"
      />
      <DiagramWire path="620,90 664,90" />
      <DiagramCell box="664 64 96 52" tone="plain" title="204" center />

      <path class="hair" d="M0 244.500H760" />

      <text class="title" y="281">Same event, again</text>
      <text class="end" x="760" y="281">Your code is not called.</text>
      <DiagramCell box="0 326 120 52" tone="plain" title="evt_3Nf8" note="Stripe" center />
      <DiagramWire path="120,352 176,352" />
      <DiagramCommit box="164 292 456 182" end="{ duplicate: true }" />
      <DiagramCell
        box="176 326 432 46"
        tone="solid"
        round="top"
        title="outbox_inbox"
        meta="unique (consumer, message_id)"
      />
      <DiagramCell
        box="176 372 432 45"
        tone="empty"
        open="top"
        round="none"
        title="invoices"
        meta="not touched"
      />
      <DiagramCell
        box="176 416 432 46"
        tone="empty"
        open="top"
        round="bottom"
        title="outbox_task"
        meta="no second task"
      />
      <DiagramWire path="620,352 664,352" />
      <DiagramCell box="664 326 96 52" tone="plain" title="204" center />
    </template>
    <template #narrow>
      <text class="title" y="13">First delivery</text>
      <text y="35">Three writes, one commit.</text>
      <DiagramCell box="63 52 200 40" tone="plain" title="evt_3Nf8" center />
      <DiagramWire path="163,92 163,116" />
      <DiagramCommit box="0 116 326 182" end="COMMIT" />
      <DiagramCell
        box="12 150 302 46"
        tone="solid"
        round="top"
        title="outbox_inbox"
        meta="stripe, evt_3Nf8"
      />
      <DiagramCell
        box="12 196 302 46"
        tone="raised"
        round="none"
        :tails="3"
        title="invoices"
        meta="paid"
      />
      <DiagramCell
        box="12 242 302 44"
        tone="solid"
        round="bottom"
        :tails="3"
        title="outbox_task"
        meta="receipt.send"
      />
      <DiagramWire path="163,298 163,322" />
      <DiagramCell box="63 322 200 40" tone="plain" title="204" center />

      <path class="hair" d="M0 394.500H326" />

      <text class="title" y="435">Same event, again</text>
      <text y="457">Your code is not called.</text>
      <DiagramCell box="63 474 200 40" tone="plain" title="evt_3Nf8" center />
      <DiagramWire path="163,514 163,538" />
      <DiagramCommit box="0 538 326 182" end="{ duplicate: true }" />
      <DiagramCell
        box="12 572 302 46"
        tone="solid"
        round="top"
        title="outbox_inbox"
        meta="already filed"
      />
      <DiagramCell
        box="12 618 302 45"
        tone="empty"
        open="top"
        round="none"
        title="invoices"
        meta="not touched"
      />
      <DiagramCell
        box="12 662 302 46"
        tone="empty"
        open="top"
        round="bottom"
        title="outbox_task"
        meta="no second task"
      />
      <DiagramWire path="163,720 163,744" />
      <DiagramCell box="63 744 200 40" tone="plain" title="204" center />
    </template>
    The id of the event commits with the work, so it is filed only if the work was done. Stripe gets
    the same answer both times.
  </DiagramFrame>
</template>
