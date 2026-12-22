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
    <svg class="wide" role="img" :aria-label="label" :viewBox="`0 0 ${wide}`">
      <slot name="wide" />
    </svg>
    <svg class="narrow" role="img" :aria-label="label" :viewBox="`0 0 ${narrow}`">
      <slot name="narrow" />
    </svg>
    <figcaption><slot /></figcaption>
  </figure>
</template>

<style>
.doc-diagram {
  container-type: inline-size;
  margin: 28px 0;
  border: 1px solid var(--hair);
  border-radius: 12px;
  background: var(--panel);

  svg {
    display: block;
    width: 100%;
    height: auto;
    padding: 36px 36px 30px;
    overflow: visible;
  }

  .narrow {
    display: none;
  }

  figcaption {
    margin: 0;
    padding: 15px 36px 17px;
    border-top: 1px solid var(--hair);
    font: 400 14px/22px var(--font-sans);
    color: var(--muted);
    text-wrap: pretty;
  }

  figcaption code {
    font: 400 13px/1 var(--font-mono);
    color: #cfcfcf;
  }

  text {
    font: 400 13.5px/1 var(--font-sans);
    fill: var(--muted);
  }

  .mono {
    font: 400 12px/1 var(--font-mono);
    font-variant-ligatures: none;
  }

  .title {
    font-size: 15px;
    font-weight: 500;
    letter-spacing: -0.015em;
    fill: var(--text);
  }

  .small {
    font-size: 12.5px;
  }

  .bright {
    fill: var(--text);
  }

  .quiet {
    fill: var(--quiet);
  }

  .ink {
    fill: #666;
  }

  .middle {
    text-anchor: middle;
  }

  .end {
    text-anchor: end;
  }

  /* A line that separates, one that measures, and the moment everything turns on. */
  .hair,
  .measure,
  .moment {
    fill: none;
    stroke: var(--hair);
  }

  .measure {
    stroke: rgba(255, 255, 255, 0.3);
  }

  .moment {
    stroke: #fff;
  }

  .group {
    fill: none;
    stroke: var(--hair-2);
  }
}

/* On a tablet the drawing takes the room of its margins, to keep its text large. */
@container (max-width: 779px) {
  .doc-diagram {
    svg {
      padding: 26px 20px 22px;
    }

    figcaption {
      padding-inline: 20px;
    }
  }
}

@container (max-width: 679px) {
  .doc-diagram {
    .wide {
      display: none;
    }

    .narrow {
      display: block;
      max-width: 420px;
      margin-inline: auto;
      padding: 24px 16px 22px;
    }

    figcaption {
      padding: 13px 16px 15px;
    }
  }
}
</style>
