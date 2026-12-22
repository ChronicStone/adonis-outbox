<template>
  <article class="panel lease">
    <div class="copy">
      <h3>Fenced leases</h3>
      <p class="body">
        Workers claim rows with <code>FOR UPDATE SKIP LOCKED</code>, backed by a claim token and
        heartbeat. A stalled worker can never settle a task another worker reclaimed.
      </p>
      <LandingGlimpse class="code" name="fence" />
    </div>
    <div
      class="chart"
      role="img"
      aria-label="Worker 1 claims a task and stalls. Its lease expires after two minutes. Worker 2 claims the task with a new token and finishes it. When worker 1 wakes up, its fence throws."
    >
      <div class="time" aria-hidden="true">
        <p class="who one">Worker 1</p>
        <div class="track one">
          <span class="held"><em>claims</em> #a7f2</span>
          <span class="stalled"><i>stalls</i></span>
          <span class="asleep" />
          <span class="thrown">fence() throws</span>
        </div>
        <p class="who two">Worker 2</p>
        <div class="track two">
          <span class="claim"><em>claims</em> #c91e</span>
          <span class="done">DONE</span>
        </div>
        <span class="expiry"><i>Lease expires</i></span>
      </div>
      <p class="key" aria-hidden="true"><i />Holds the task</p>
    </div>
  </article>
</template>

<style scoped>
.panel.lease {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.42fr);
}

.copy {
  display: flex;
  flex-direction: column;
  padding: 36px;
}

.landing .copy .body {
  margin-top: 10px;
}

.body code {
  font-size: 14px;
  color: #cfcfcf;
}

.code {
  margin-top: auto !important;
  padding-top: 36px;
}

.chart {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 28px;
  padding: 44px 40px 34px;
  border-left: 1px solid var(--hair);
}

.time {
  position: relative;
  padding-top: 40px;
  animation: pass 3.2s 0.3s linear both paused;
}

.in .time {
  animation-play-state: running;
}

/* Time runs from left to right, once. */
@keyframes pass {
  from {
    clip-path: inset(0 100% 0 0);
  }

  to {
    clip-path: inset(0 0 0 0);
  }
}

.landing .who {
  font-size: 14px;
  line-height: 20px;
  color: var(--quiet);
}

.landing .who.two {
  margin-top: 26px;
}

.track {
  position: relative;
  height: 46px;
  margin-top: 8px;
  font: 400 13px/46px var(--font-mono);
}

.track span {
  position: absolute;
  inset-block: 0;
  white-space: nowrap;
}

.held {
  left: 0;
  width: 26%;
  padding-left: 16px;
  border-radius: 7px 0 0 7px;
  background: #f3f3f3;
  color: var(--ink);
}

/* Silent, but the lease still runs: the task is still its own. */
.stalled {
  left: 26%;
  width: 26%;
  background: repeating-linear-gradient(-55deg, #f3f3f3 0 1.5px, transparent 1.5px 7px) #4a4a4a;
}

.stalled i {
  position: absolute;
  left: 12px;
  top: 12px;
  padding: 0 8px;
  border-radius: 4px;
  background: var(--panel);
  color: #cfcfcf;
  font-style: normal;
  line-height: 22px;
}

.asleep {
  left: 52%;
  width: 25%;
  border: 1px dashed rgba(255, 255, 255, 0.2);
  border-left: 0;
  border-radius: 0 7px 7px 0;
}

.thrown {
  left: calc(77% + 12px);
  color: #fff;
}

.claim {
  left: 52%;
  width: 40%;
  padding-left: 16px;
  border-radius: 0 7px 7px 0;
  background: #f3f3f3;
  color: var(--ink);
}

em {
  font-style: normal;
}

.done {
  left: calc(92% - 50px);
  color: #666;
}

.expiry {
  position: absolute;
  left: 52%;
  top: 0;
  bottom: -4px;
  border-left: 1px solid #fff;
}

.expiry i {
  position: absolute;
  left: 12px;
  top: -4px;
  font-size: 14px;
  font-style: normal;
  line-height: 20px;
  white-space: nowrap;
  color: #fff;
}

.landing .key {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  line-height: 20px;
  color: var(--quiet);
}

.key i {
  width: 18px;
  height: 8px;
  border-radius: 2px;
  background: #f3f3f3;
}

@media (max-width: 999px) {
  .panel.lease {
    grid-template-columns: minmax(0, 1fr);
  }

  .chart {
    border-left: 0;
    border-top: 1px solid var(--hair);
  }
}

@media (max-width: 520px) {
  .copy {
    padding: 26px 20px 22px;
  }

  .chart {
    padding: 30px 20px 26px;
  }

  .track {
    font-size: 12px;
  }

  em {
    display: none;
  }

  .held,
  .claim {
    padding-left: 11px;
  }

  .stalled i {
    left: 9px;
    padding: 0 6px;
  }

  .asleep {
    width: 9%;
  }

  .thrown {
    left: calc(61% + 8px);
  }

  .claim {
    width: 46%;
  }

  .done {
    left: calc(98% - 42px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .time {
    clip-path: none;
  }
}
</style>
