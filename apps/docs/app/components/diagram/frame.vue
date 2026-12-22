<script setup lang="ts">
/** Two drawings of one idea, so that its text stays readable: scaled down, a wide one would not. */
defineProps<{
  /** What the drawing says, for who cannot see it. */
  label: string
  /** The size of each drawing, as "width height". */
  narrow: string
  wide: string
}>()
</script>

<template>
  <figure class="doc-diagram">
    <!-- The materials. Apart from the drawings: from a hidden one, they would not paint. -->
    <svg class="materials" aria-hidden="true">
      <defs>
        <linearGradient id="diagram-light" x2="0" y2="1">
          <stop stop-color="#fff" />
          <stop offset="1" stop-color="#d9d9d9" />
        </linearGradient>
        <linearGradient id="diagram-graphite" x2="0" y2="1">
          <stop stop-color="#444" />
          <stop offset="1" stop-color="#343434" />
        </linearGradient>
        <linearGradient id="diagram-graphite-edge" x2="0" y2="1">
          <stop stop-color="#fff" stop-opacity=".22" />
          <stop offset=".5" stop-color="#fff" stop-opacity=".07" />
          <stop offset="1" stop-color="#fff" stop-opacity=".03" />
        </linearGradient>
        <linearGradient id="diagram-body" x2="0" y2="1">
          <stop stop-color="#2e2e2e" />
          <stop offset="1" stop-color="#222" />
        </linearGradient>
        <linearGradient id="diagram-well-edge" x2="0" y2="1">
          <stop stop-color="#000" stop-opacity=".7" />
          <stop offset="1" stop-color="#fff" stop-opacity=".1" />
        </linearGradient>
        <linearGradient id="diagram-step" x2="0" y2="1">
          <stop stop-color="#fff" stop-opacity=".2" />
          <stop offset="1" stop-color="#fff" stop-opacity=".02" />
        </linearGradient>
        <filter id="diagram-lift" x="-30%" y="-40%" width="160%" height="220%">
          <feDropShadow dx="0" dy="1" stdDeviation="1" flood-opacity=".5" />
          <feDropShadow dx="0" dy="7" stdDeviation="8" flood-opacity=".38" />
        </filter>
        <!-- In the units of the drawing: a straight line has no height to take a share of. -->
        <filter
          id="diagram-glow"
          filterUnits="userSpaceOnUse"
          x="-40"
          y="-40"
          width="860"
          height="1000"
        >
          <feGaussianBlur stdDeviation="5" />
        </filter>
      </defs>
    </svg>
    <div class="stage">
      <svg class="wide" role="img" :aria-label="label" :viewBox="`0 0 ${wide}`">
        <slot name="wide" />
      </svg>
      <svg class="narrow" role="img" :aria-label="label" :viewBox="`0 0 ${narrow}`">
        <slot name="narrow" />
      </svg>
    </div>
    <figcaption><slot /></figcaption>
  </figure>
</template>

<style>
.doc-diagram {
  container-type: inline-size;
  margin: 32px 0 36px;

  .materials {
    position: absolute;
    width: 0;
    height: 0;
  }

  .stage {
    padding: 40px 37px 42px;
    border: 1px solid var(--hair);
    border-radius: 16px;
    background: radial-gradient(110% 100% at 50% 0, #1e1e1e, #151515 70%);
  }

  .stage svg {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
  }

  .stage .narrow {
    display: none;
  }

  figcaption {
    margin: 14px 0 0;
    font: 400 14px/22px var(--font-sans);
    color: var(--quiet);
    text-wrap: pretty;
  }

  figcaption code {
    font: 400 13px/1 var(--font-mono);
    color: #cfcfcf;
  }

  text {
    font: 400 13.5px/1 var(--font-sans);
    fill: #a6a6a6;
  }

  .heading {
    font-size: 17px;
    font-weight: 500;
    letter-spacing: -0.025em;
    fill: var(--text);
  }

  .name {
    font-size: 15.5px;
    font-weight: 500;
    letter-spacing: -0.02em;
    fill: #f2f2f2;
  }

  .small {
    font-size: 12.5px;
  }

  .mono {
    font: 400 12px/1 var(--font-mono);
    font-variant-ligatures: none;
  }

  /* Engraved, like the labels on the object of the landing page. */
  .state {
    font: 400 11px/1 var(--font-mono);
    letter-spacing: 0.05em;
  }

  .bright {
    fill: #f2f2f2;
  }

  .quiet {
    fill: var(--quiet);
  }

  .ink {
    fill: #111;
  }

  .middle {
    text-anchor: middle;
  }

  .end {
    text-anchor: end;
  }

  .glow {
    fill: none;
    stroke: rgba(255, 255, 255, 0.5);
    stroke-width: 4;
    filter: url('#diagram-glow');
  }

  .grid {
    stroke: rgba(255, 255, 255, 0.06);
  }
}

/* On a tablet the drawing takes the room of its margins, to keep its text large. */
@container (max-width: 779px) {
  .doc-diagram .stage {
    padding: 28px 20px 30px;
  }
}

@container (max-width: 679px) {
  .doc-diagram {
    .stage {
      padding: 26px 15px 28px;
      border-radius: 14px;
    }

    .stage .wide {
      display: none;
    }

    .stage .narrow {
      display: block;
      max-width: 390px;
      margin-inline: auto;
    }
  }
}
</style>
