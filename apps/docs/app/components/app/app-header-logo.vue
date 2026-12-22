<template>
  <span class="logo">
    <BrandMark />
    <span class="wordmark">adonis<span class="slash" aria-hidden="true">/</span>outbox</span>
  </span>
</template>

<style scoped>
.logo {
  display: flex;
  align-items: center;
  gap: 11px;
  color: var(--text);
  font-size: 16px;
  font-weight: 500;
  letter-spacing: -0.015em;
  white-space: nowrap;
}

.wordmark {
  display: inline-flex;
  align-items: baseline;
}

.slash {
  margin: 0 1px;
  color: var(--quiet);
  font-weight: 400;
}
</style>
