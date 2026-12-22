<script setup lang="ts">
defineProps<{ id: string; eyebrow: string }>()
</script>

<template>
  <div class="heading" data-reveal>
    <p class="eyebrow">{{ eyebrow }}</p>
    <h2 :id="id"><slot name="title" /></h2>
    <p class="lead"><slot /></p>
  </div>
</template>

<style scoped>
.heading {
  display: grid;
  grid-template-columns: minmax(0, 1.42fr) minmax(0, 1fr);
  column-gap: 24px;
  align-items: end;
}

.eyebrow {
  grid-column: 1 / -1;
  font-size: 15px;
  line-height: 24px;
  color: var(--quiet);
}

.landing h2 {
  margin-top: 14px;
}

.lead {
  padding-bottom: 4px;
  font-size: 18px;
  line-height: 29px;
  color: var(--muted);
  text-wrap: pretty;
}

@media (max-width: 999px) {
  .heading {
    grid-template-columns: minmax(0, 1fr);
  }

  .landing .lead {
    margin-top: 18px;
    max-width: 31em;
    font-size: 17px;
    line-height: 27px;
  }
}
</style>
