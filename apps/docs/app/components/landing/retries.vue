<script setup lang="ts">
const MINUTES_IN_DAY = 1440

const LADDER = [
  { label: '1m', minutes: 1 },
  { label: '5m', minutes: 5 },
  { label: '30m', minutes: 30 },
  { label: '2h', minutes: 120 },
  { label: '6h', minutes: 360 },
  { label: '12h', minutes: 720 },
  { label: '24h', minutes: MINUTES_IN_DAY },
]

// A log scale: a linear one would hide the first four steps.
const steps = LADDER.map(({ label, minutes }) => ({
  height: `${Math.round(12 + (88 * Math.log(minutes)) / Math.log(MINUTES_IN_DAY))}%`,
  label,
}))
</script>

<template>
  <div class="retries">
    <article class="panel ladder">
      <div class="top">
        <div>
          <h3>Backoff ladder &amp; jitter</h3>
          <p class="body">
            Seven retries from 1 min to 24 h with configurable jitter. Exhausted tasks stay visible
            until you requeue or ignore them.
          </p>
        </div>
        <p class="jitter" title="Each retry runs up to 20% sooner, at random">
          <i aria-hidden="true" /><code>retryJitter: 0.2</code>
        </p>
      </div>
      <ol>
        <li v-for="({ height, label }, index) in steps" :key="label" :style="{ '--at': index }">
          <span class="step" :style="{ height }" />
          <span class="label">{{ label }}</span>
        </li>
      </ol>
    </article>
    <article class="panel wait">
      <h3>Pause without burning retries</h3>
      <p class="body">
        Return <code>taskWait()</code> to park a task until a timestamp or signal — then wake it
        early with <code>outbox.release()</code>.
      </p>
      <LandingGlimpse class="code" name="wait" />
    </article>
  </div>
</template>

<style scoped>
.retries {
  display: grid;
  grid-template-columns: minmax(0, 1.42fr) minmax(0, 1fr);
  gap: 24px;
}

.ladder,
.wait {
  padding: 36px;
}

.top {
  display: flex;
  justify-content: space-between;
  gap: 24px;
}

.landing :is(.top, .wait) .body {
  margin-top: 10px;
}

.landing .jitter {
  display: flex;
  align-items: center;
  align-self: start;
  gap: 9px;
  padding: 0 11px;
  border: 1px solid var(--hair-2);
  border-radius: 99px;
  font-size: 13px;
  line-height: 28px;
  white-space: nowrap;
  color: var(--muted);
}

.jitter i {
  width: 14px;
  height: 11px;
}

ol {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  height: 196px;
  margin-top: 40px !important;
  padding: 0;
  list-style: none;
}

li {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  align-items: end;
}

.step {
  position: relative;
  border-top: 1.5px solid #f3f3f3;
  background: linear-gradient(rgba(255, 255, 255, 0.1), transparent);
  transform-origin: bottom;
  transition:
    transform 0.8s calc(var(--at) * 70ms + 0.2s) var(--ease),
    opacity 0.6s calc(var(--at) * 70ms + 0.2s);
}

/* The share of each delay that is random. */
.jitter i,
.step::before {
  background: repeating-linear-gradient(
    -55deg,
    rgba(255, 255, 255, 0.34) 0 1px,
    transparent 1px 5px
  );
}

.step::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 11px;
}

.live [data-reveal]:not(.in) .step {
  transform: scaleY(0.2);
  opacity: 0;
}

.label {
  margin-top: 12px;
  font: 400 13px/20px var(--font-mono);
  color: var(--quiet);
}

.wait {
  display: flex;
}

.wait code {
  font-size: 14px;
  color: #cfcfcf;
}

.wait .code {
  margin-top: auto !important;
  padding-top: 36px;
}

@media (max-width: 999px) {
  .retries {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
}

@media (max-width: 520px) {
  .ladder,
  .wait {
    padding: 26px 20px 24px;
  }

  .top {
    flex-direction: column;
    gap: 16px;
  }

  ol {
    height: 164px;
    margin-top: 28px !important;
  }

  .label {
    font-size: 12px;
  }
}
</style>
