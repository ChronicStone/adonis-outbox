<template>
  <DiagramFrame
    label="The runner claims a planned delivery as PROCESSING, then marks it DELIVERY_UNCERTAIN in Postgres before it calls send(). If the provider accepts, the delivery is SENT. If it refuses, nothing left and the delivery is retried. After a timeout or a crash, the mark stays and the message is held for an operator."
    wide="760 252"
    narrow="326 566"
  >
    <template #wide>
      <rect class="group" rx="10" x=".5" y="42.500" width="423" height="132" />
      <text class="mono quiet" x="16" y="66">POSTGRES</text>
      <DiagramCell box="16 98 84 56" tone="plain" title="PLANNED" note="Waits" center />
      <DiagramWire path="100,126 128,126" />
      <DiagramCell box="128 98 108 56" tone="plain" title="PROCESSING" note="Claimed" center />
      <DiagramWire path="236,126 264,126" />
      <DiagramCell
        box="264 98 146 56"
        tone="solid"
        title="DELIVERY_UNCERTAIN"
        note="Marked before the call"
        center
      />
      <DiagramWire path="410,126 456,126" />
      <DiagramCell box="456 0 72 252" tone="plain" title="send()" note="Provider" center />

      <path class="measure" d="M264.500 188V196M264.500 192H455.500M455.500 188V196" />
      <text class="small middle" x="360" y="214">A crash here leaves the mark</text>

      <DiagramWire path="528,38 560,38" />
      <DiagramCell box="560 0 200 76" tone="solid" />
      <text class="mono" style="fill: #111" x="574" y="24">SENT</text>
      <text class="small ink" x="574" y="43">The provider accepted</text>
      <text class="mono ink" x="574" y="62">sent(tx), same commit</text>
      <DiagramWire path="528,126 560,126" />
      <DiagramCell box="560 88 200 76" tone="plain" />
      <text class="mono bright" x="574" y="112">FAILED</text>
      <text class="small" x="574" y="131">It refused: safe to retry</text>
      <text class="mono quiet" x="574" y="150">mayHaveLeft: false</text>
      <DiagramWire path="528,214 560,214" />
      <DiagramCell box="560 176 200 76" tone="plain" />
      <DiagramHatch box="718 189 28 50" />
      <text class="mono bright" x="574" y="200">DELIVERY_UNCERTAIN</text>
      <text class="small" x="574" y="219">Timeout or crash: held</text>
      <text class="mono quiet" x="574" y="238">mayHaveLeft: true</text>
    </template>
    <template #narrow>
      <rect class="group" rx="10" x=".5" y=".5" width="325" height="229" />
      <text class="mono quiet" x="16" y="24">POSTGRES</text>
      <DiagramCell box="16 40 294 40" tone="plain" title="PLANNED" meta="waits" />
      <DiagramWire path="163,80 163,102" />
      <DiagramCell box="16 102 294 40" tone="plain" title="PROCESSING" meta="claimed" />
      <DiagramWire path="163,142 163,164" />
      <DiagramCell
        box="16 164 294 52"
        tone="solid"
        title="DELIVERY_UNCERTAIN"
        note="Marked before the call"
      />
      <DiagramWire path="163,216 163,256" />
      <DiagramCell box="0 256 326 44" tone="plain" title="send()" meta="provider" />
      <DiagramWire path="16.5,300 16.5,528 44,528" />
      <DiagramWire path="16.5,340 16.5,362 44,362" />
      <DiagramWire path="16.5,420 16.5,445 44,445" />

      <DiagramCell box="44 324 282 76" tone="solid" />
      <text class="mono" style="fill: #111" x="58" y="348">SENT</text>
      <text class="small ink" x="58" y="367">The provider accepted</text>
      <text class="mono ink" x="58" y="386">sent(tx), same commit</text>
      <DiagramCell box="44 407 282 76" tone="plain" />
      <text class="mono bright" x="58" y="431">FAILED</text>
      <text class="small" x="58" y="450">It refused: safe to retry</text>
      <text class="mono quiet" x="58" y="469">mayHaveLeft: false</text>
      <DiagramCell box="44 490 282 76" tone="plain" />
      <DiagramHatch box="262 503 50 50" />
      <text class="mono bright" x="58" y="514">DELIVERY_UNCERTAIN</text>
      <text class="small" x="58" y="533">Timeout or crash: held</text>
      <text class="mono quiet" x="58" y="552">mayHaveLeft: true</text>
    </template>
    The uncertain mark is written before the call, so unknown outcomes default to held — never
    auto-resent until the provider confirms or an operator acts.
  </DiagramFrame>
</template>
