<script setup lang="ts">
defineProps<{ term: string }>()
</script>

<template>
  <div class="term-note">
    <dl>
      <dt><dfn>{{ term }}</dfn></dt>
      <dd><slot /></dd>
    </dl>
  </div>
</template>

<style scoped>
.term-note {
  container-type: inline-size;
  margin-block: 1.75rem;
  padding-block: 1rem;
  border-block: 1px solid var(--hair-2);
}

dl {
  display: grid;
  gap: 0.25rem;
  margin: 0;
  line-height: 1.5rem;
}

dt {
  font-size: 1rem;
  font-weight: 500;
  letter-spacing: -0.02em;
  color: var(--text);
}

dfn {
  font-style: normal;
}

dd,
dd :deep(p) {
  margin: 0;
  color: var(--muted);
  font-size: 0.9375rem;
  line-height: inherit;
}

@container (min-width: 35rem) {
  dl {
    grid-template-columns: 7rem 1fr;
    column-gap: 1.5rem;
    align-items: baseline;
  }
}
</style>
