<script setup lang="ts">
const received = ref(2)
</script>

<template>
  <article class="panel module">
    <p class="side">Inbound</p>
    <h3>Idempotent webhooks</h3>
    <p class="body">
      The outbox commits what you send. <code>OutboxInbox</code> commits what you receive —
      deduplicating retries by message ID inside the same transaction.
    </p>
    <div class="log">
      <p><span>evt_3Nf8</span><i /><b class="ran">runs, commits</b></p>
      <p :key="received" class="again"><span>evt_3Nf8</span><i /><b>{ duplicate: true }</b></p>
    </div>
    <div class="foot">
      <span aria-live="polite">Delivered {{ received }}×, processed once</span>
      <div class="seg">
        <button type="button" @click="received += 1">Deliver again</button>
      </div>
    </div>
    <div class="code"><LandingGlimpse name="inbox" /></div>
  </article>
</template>

<style scoped>
.log {
  display: grid;
  align-content: space-between;
  height: 52px;
  margin-top: 34px;
  font: 400 13px/22px var(--font-mono);
}

.landing .log p {
  display: flex;
  align-items: center;
  gap: 14px;
  color: var(--quiet);
}

.log i {
  flex: 1;
  height: 1px;
  background: var(--hair-2);
}

.log b {
  font-weight: 400;
}

.ran {
  padding: 0 8px;
  border-radius: 5px;
  background: #f3f3f3;
  color: var(--ink);
}

.again b {
  animation: arrive 0.7s var(--ease);
}

.again i {
  transform-origin: left;
  animation: travel 0.5s var(--ease);
}

@keyframes arrive {
  from {
    color: #fff;
    opacity: 0;
  }
}

@keyframes travel {
  from {
    background: #fff;
    transform: scaleX(0);
  }
}

@media (max-width: 520px) {
  .log {
    font-size: 12px;
  }
}
</style>
