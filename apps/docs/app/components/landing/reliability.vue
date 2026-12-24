<template>
  <section id="reliability" class="section wrap" aria-labelledby="reliability-title">
    <LandingHeading id="reliability-title" eyebrow="Production reliability">
      <template #title>What happens when a worker&nbsp;stops?</template>
      Another worker can take over unfinished tasks. For emails and webhooks, the outbox also tracks
      which messages may already have reached their destination.
    </LandingHeading>
    <div class="modules">
      <LandingLease data-reveal />
      <div class="wire" data-reveal>
        <LandingDelivery />
        <LandingInbox />
      </div>
      <LandingRetries data-reveal />
    </div>
  </section>
</template>

<style scoped>
.modules {
  display: grid;
  gap: 24px;
  margin-top: 60px;
}

.wire {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 24px;
}

@media (max-width: 999px) {
  .modules {
    gap: 16px;
    margin-top: 40px;
  }

  .wire {
    grid-template-columns: minmax(0, 1fr);
  }

  .wire > :last-child {
    margin-top: 16px;
  }
}
</style>
