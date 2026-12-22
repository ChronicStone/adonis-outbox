<script setup lang="ts">
const copy = useTemplateRef<HTMLElement>('copy')
</script>

<template>
  <section class="hero" aria-labelledby="hero-title">
    <!-- The box keeps its size before the scene loads, so nothing moves when it does. -->
    <div class="stage">
      <ClientOnly>
        <LandingHeroScene :copy="copy" />
      </ClientOnly>
    </div>
    <div ref="copy" class="wrap copy">
      <p class="pill rise">Transactional Outbox<i aria-hidden="true">·</i>AdonisJS 7</p>
      <h1 id="hero-title" class="rise">Jobs that commit with&nbsp;your&nbsp;data.</h1>
      <p class="lead rise">
        Background tasks inside your Postgres transaction. Zero Redis, zero lost writes, typed
        end&nbsp;to&nbsp;end.
      </p>
      <div class="cta rise">
        <NuxtLink class="btn" to="/getting-started/introduction">Get started</NuxtLink>
        <LandingCommand />
      </div>
      <ul class="meta rise">
        <li>Drizzle &amp; Lucid</li>
        <li>Postgres</li>
        <li>Standard Schema</li>
        <li>OpenTelemetry</li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.hero {
  position: relative;
  height: calc(100svh - 80px);
  min-height: 590px;
  max-height: 940px;
}

.hero::before {
  content: '';
  position: absolute;
  inset: -80px 0 -120px;
  background: radial-gradient(46% 52% at 70% 50%, rgba(255, 255, 255, 0.045), transparent);
  pointer-events: none;
}

.stage {
  position: absolute;
  left: 0;
  top: -80px;
  width: 100%;
  height: calc(100% + 80px);
}

.copy {
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  padding-bottom: 72px;
  pointer-events: none;
}

.copy > * {
  pointer-events: auto;
}

.pill {
  display: inline-flex;
  gap: 8px;
  height: 30px;
  align-items: center;
  padding: 0 13px;
  border: 1px solid var(--hair-2);
  border-radius: 99px;
  font-size: 13.5px;
  color: var(--muted);
}

.pill i {
  color: #5c5c5c;
  font-style: normal;
}

.landing h1 {
  margin-top: 28px;
  max-width: 8.2em;
  font-size: clamp(46px, 4.7vw, 70px);
  font-weight: 500;
  line-height: 1.02;
  letter-spacing: -0.045em;
  text-wrap: balance;
}

.landing .lead {
  margin-top: 24px;
  max-width: 25em;
  font-size: 18px;
  line-height: 29px;
  color: var(--muted);
  text-wrap: pretty;
}

.cta {
  margin-top: 36px;
}

.meta {
  position: absolute;
  left: 0;
  bottom: 44px;
  display: flex;
  flex-wrap: wrap;
  padding: 0;
  list-style: none;
  font-size: 14px;
  line-height: 24px;
  color: var(--quiet);
}

.meta li:not(:last-child)::after {
  content: '·';
  margin: 0 10px;
  color: #4c4c4c;
}

.rise {
  animation: rise 0.9s var(--ease) both;
}

h1.rise {
  animation-delay: 0.06s;
}

.lead.rise {
  animation-delay: 0.14s;
}

.cta.rise {
  animation-delay: 0.22s;
}

.meta.rise {
  animation-delay: 0.4s;
}

@keyframes rise {
  from {
    transform: translateY(14px);
    opacity: 0;
  }
}

@media (max-width: 999px) {
  .hero {
    height: auto;
    max-height: none;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding-bottom: 64px;
  }

  .hero::before {
    background: radial-gradient(80% 30% at 50% 66%, rgba(255, 255, 255, 0.045), transparent);
  }

  .copy {
    position: static;
    height: auto;
    padding: 24px 0 0;
  }

  .landing h1 {
    margin-top: 22px;
    font-size: clamp(42px, 11.6vw, 64px);
  }

  .landing .lead {
    margin-top: 18px;
    font-size: 17px;
    line-height: 27px;
  }

  .cta {
    margin-top: 26px;
  }

  .stage {
    position: relative;
    top: 0;
    order: 1;
    height: min(100vw, 640px);
    margin-top: 6px;
    -webkit-mask: linear-gradient(#000 82%, transparent);
    mask: linear-gradient(#000 82%, transparent);
  }

  .meta {
    left: 24px;
    right: 24px;
    bottom: 0;
  }
}

@media (max-width: 520px) {
  .meta {
    left: 20px;
    right: 20px;
    font-size: 13px;
  }

  .meta li:not(:last-child)::after {
    margin: 0 7px;
  }
}
</style>
