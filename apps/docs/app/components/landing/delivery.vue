<script setup lang="ts">
const lost = ref(false)
</script>

<template>
  <article class="panel module">
    <p class="side">Outbound</p>
    <h3>No silent double-sends</h3>
    <p class="body">
      <code>DeliveryRunner</code> marks each message <code>DELIVERY_UNCERTAIN</code> before calling
      your provider. On timeout, it holds instead of retrying blindly.
    </p>
    <div class="flow" :class="{ lost }">
      <span class="state">PLANNED</span>
      <i />
      <span class="state mid">DELIVERY_UNCERTAIN</span>
      <i class="last" />
      <span class="state end">SENT</span>
    </div>
    <div class="foot">
      <span aria-live="polite">{{ lost ? 'Held — never auto-resent' : 'Recorded as sent' }}</span>
      <div class="seg" role="group" aria-label="The provider">
        <button type="button" :aria-pressed="!lost" @click="lost = false">Replies</button>
        <button type="button" :aria-pressed="lost" @click="lost = true">Times out</button>
      </div>
    </div>
    <div class="code"><LandingGlimpse name="delivery" /></div>
  </article>
</template>

<style scoped>
.flow {
  display: flex;
  align-items: center;
  height: 52px;
  margin-top: 34px;
  font: 400 13px/1 var(--font-mono);
}

.state {
  display: grid;
  place-items: center;
  height: 40px;
  padding: 0 14px;
  border: 1px solid var(--hair-2);
  border-radius: 7px;
  color: var(--quiet);
  transition:
    background 0.4s 0.15s,
    border-color 0.4s 0.15s,
    color 0.4s 0.15s;
}

.end,
.lost .mid {
  border-color: #f3f3f3;
  background: #f3f3f3;
  color: var(--ink);
}

.lost .end {
  border-style: dashed;
  border-color: var(--hair-2);
  background: transparent;
  color: var(--quiet);
}

.flow i {
  position: relative;
  flex: 1;
  height: 1px;
  background: var(--hair-2);
}

.flow i::after {
  content: '';
  position: absolute;
  inset: 0;
  background: #fff;
  transform-origin: left;
  transition: transform 0.6s var(--ease);
}

.lost .last::after {
  transform: scaleX(0);
}

@media (max-width: 520px) {
  .flow {
    font-size: 11.5px;
  }

  .state {
    padding: 0 9px;
  }
}

@media (max-width: 360px) {
  .flow {
    font-size: 10.5px;
  }

  .state {
    padding: 0 7px;
  }
}
</style>
