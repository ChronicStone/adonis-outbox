<script setup lang="ts">
const on = ref(false)
</script>

<template>
  <section id="features" class="section wrap" aria-labelledby="features-title">
    <LandingHeading id="features-title" eyebrow="Batteries included">
      <template #title>Just Postgres. Nothing&nbsp;extra to&nbsp;run.</template>
      No broker, no cron daemon, no extra infra. Your queue lives right beside your data.
    </LandingHeading>
    <ul class="cards" data-reveal>
      <li>
        <div class="demo switch">
          <button
            type="button"
            role="switch"
            :aria-checked="on"
            aria-label="mailer"
            @click="on = !on"
          >
            <code>mailer</code>
            <i />
          </button>
          <span aria-live="polite" :class="{ on }">{{ on ? 'running' : '3 queued · held' }}</span>
        </div>
        <h3>Integration switches</h3>
        <p class="body">
          Pause an integration's queue without dropping jobs. Flip it back on and queued tasks drain
          automatically.
        </p>
      </li>
      <li>
        <div class="demo clock">
          <p><span>Sat 27 Mar</span><b>09:00</b><span>UTC+1</span></p>
          <p><span>Sun 28 Mar</span><b>09:00</b><span>UTC+2</span></p>
        </div>
        <h3>Standing clocks</h3>
        <p class="body">
          Run recurring jobs on an interval or local schedule. Daylight-saving aware, with zero cron
          servers.
        </p>
      </li>
      <li>
        <div class="demo lanes">
          <p><code>sites</code><span class="offline">offline</span></p>
          <p><code>main</code><span class="chip">site.build</span></p>
        </div>
        <h3>Worker lanes &amp; failover</h3>
        <p class="body">
          Isolate slow jobs on dedicated workers. If a lane goes offline, other workers pick up the
          slack automatically.
        </p>
      </li>
      <li>
        <div class="demo serial">
          <p><code>site:42</code><span class="chip">running</span><span class="next">next</span></p>
          <p><code>site:77</code><span class="chip">running</span></p>
        </div>
        <h3>Serialized per key</h3>
        <p class="body">
          Tasks sharing a <code>serialKey</code> never overlap — enforced natively by a Postgres
          partial unique index.
        </p>
      </li>
      <li>
        <div class="demo"><LandingGlimpse class="small" name="requeue" /></div>
        <h3>Queryable queue &amp; CLI</h3>
        <p class="body">
          Inspect with SQL or <code>node ace outbox:status</code>. Requeue, cancel, ignore, or run
          now with a full audit trail.
        </p>
      </li>
      <li>
        <div class="demo trace">
          <p><code>POST /invoices</code><i style="--from: 0%; --to: 58%" /></p>
          <p><code>outbox.record</code><i style="--from: 34%; --to: 48%" /></p>
          <p><code>task invoice.send</code><i class="own" style="--from: 60%; --to: 100%" /></p>
        </div>
        <h3>OpenTelemetry &amp; instant tests</h3>
        <p class="body">
          Drop-in OTel spans, typed AdonisJS events like <code>outbox:exhausted</code>, and an
          in-memory driver for zero-DB tests.
        </p>
      </li>
    </ul>
  </section>
</template>

<style scoped>
/* One sheet, ruled by hairlines. */
.cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  margin-top: 60px !important;
  padding: 0;
  border: 1px solid var(--hair);
  border-radius: 12px;
  background: #212121;
  overflow: hidden;
  list-style: none;
}

li {
  padding: 32px 32px 36px;
  background: var(--panel);
}

.landing h3 {
  margin-top: 30px;
  font-size: 19px;
  line-height: 28px;
}

h3 code {
  font-size: 17px;
  letter-spacing: -0.02em;
}

.landing .body {
  margin-top: 6px;
}

.body code {
  font-size: 13.5px;
  color: #cfcfcf;
}

.demo {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
  height: 128px;
  font: 400 13px/26px var(--font-mono);
  color: var(--quiet);
}

.landing .demo p {
  display: flex;
  align-items: center;
}

.chip {
  padding: 0 10px;
  border-radius: 5px;
  background: #f3f3f3;
  color: var(--ink);
}

/* switch */
.switch {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
}

.switch button {
  display: flex;
  align-items: center;
  gap: 16px;
  color: var(--text);
  font-size: 15px;
}

.switch i {
  position: relative;
  width: 44px;
  height: 26px;
  border-radius: 99px;
  background: #2f2f2f;
  transition: background 0.3s;
}

.switch i::after {
  content: '';
  position: absolute;
  left: 3px;
  top: 3px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #9a9a9a;
  transition:
    transform 0.35s var(--ease),
    background 0.3s;
}

.switch [aria-checked='true'] i {
  background: #f3f3f3;
}

.switch [aria-checked='true'] i::after {
  background: #161616;
  transform: translateX(18px);
}

.switch span {
  transition: color 0.3s;
}

.switch .on {
  color: #fff;
}

/* clock */
.clock p {
  justify-content: space-between;
}

.clock b {
  font: 500 26px/30px var(--font-sans);
  letter-spacing: -0.03em;
  color: var(--text);
}

/* lanes, serial key */
.lanes code,
.serial code {
  width: 76px;
}

.lanes span {
  flex: 1;
}

.offline,
.next {
  padding: 0 10px;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1px var(--hair-2);
}

.next {
  margin-left: 6px;
}

.serial .chip {
  min-width: 48%;
}

/* requeue */
.demo .small {
  font-size: 13px;
  line-height: 24px;
}

/* trace */
.trace {
  gap: 8px;
}

.trace code {
  flex: none;
  width: 148px;
}

.trace i {
  position: relative;
  flex: 1;
  height: 8px;
}

.trace i::after {
  content: '';
  position: absolute;
  inset: 0 calc(100% - var(--to)) 0 var(--from);
  border-radius: 2px;
  background: #5a5a5a;
}

.trace .own::after {
  background: #f3f3f3;
}

@media (max-width: 999px) {
  .cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    margin-top: 40px !important;
  }
}

@media (max-width: 640px) {
  .cards {
    grid-template-columns: minmax(0, 1fr);
  }

  li {
    padding: 22px 20px 28px;
  }

  .demo {
    height: 126px;
  }

  .landing h3 {
    margin-top: 16px;
  }
}
</style>
