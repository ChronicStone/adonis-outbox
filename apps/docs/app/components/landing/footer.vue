<template>
  <footer class="footer">
    <div class="inner">
      <p>MIT licensed<i aria-hidden="true">·</i>AdonisJS 7</p>
      <nav aria-label="Footer">
        <NuxtLink to="/getting-started/introduction">Docs</NuxtLink>
        <NuxtLink to="/operations/api-reference">API</NuxtLink>
        <NuxtLink to="/changelog">Changelog</NuxtLink>
        <a href="https://github.com/ChronicStone/adonis-outbox">GitHub</a>
        <a href="https://www.npmjs.com/package/adonis-outbox">npm</a>
      </nav>
    </div>
  </footer>
</template>

<style scoped>
.footer {
  border-top: 1px solid var(--hair);
  font-size: 14px;
  line-height: 24px;
  color: var(--quiet);
}

.inner {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px 24px;
  width: min(1200px, 100% - 96px);
  margin-inline: auto;
  padding: 30px 0 34px;
}

i {
  margin: 0 10px;
  font-style: normal;
  color: #4c4c4c;
}

nav {
  display: flex;
  gap: 28px;
}

a {
  transition: color 0.2s;
}

a:hover {
  color: var(--text);
}

@media (max-width: 999px) {
  .inner {
    width: calc(100% - 48px);
  }
}

@media (max-width: 520px) {
  .inner {
    width: calc(100% - 40px);
  }

  nav {
    gap: 20px;
  }
}
</style>
