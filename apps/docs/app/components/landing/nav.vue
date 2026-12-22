<template>
  <header class="nav wrap">
    <NuxtLink class="logo" to="/" aria-label="adonis-outbox, home">
      <BrandMark />
      <span class="wordmark">adonis<span class="slash" aria-hidden="true">/</span>outbox</span>
    </NuxtLink>
    <nav aria-label="Main">
      <NuxtLink to="/getting-started/introduction">Docs</NuxtLink>
      <NuxtLink class="wide" to="/operations/api-reference">API</NuxtLink>
      <NuxtLink to="/changelog">Changelog</NuxtLink>
      <a href="https://github.com/ChronicStone/adonis-outbox">GitHub</a>
    </nav>
  </header>
</template>

<style scoped>
.nav {
  position: relative;
  z-index: 2;
  display: flex;
  justify-content: space-between;
  align-items: center;
  height: 80px;
  font-size: 15px;
}

.logo {
  display: flex;
  align-items: center;
  gap: 11px;
  font-weight: 500;
  font-size: 16px;
  letter-spacing: -0.015em;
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

nav {
  display: flex;
  gap: 32px;
}

nav a {
  color: var(--muted) !important;
  padding: 8px 0;
  transition: color 0.2s;
}

nav a:hover {
  color: var(--text) !important;
}

@media (max-width: 999px) {
  .nav {
    height: 64px;
  }

  nav {
    gap: 24px;
  }
}

/* The docs lead to the API, and the footer has every link. */
@media (max-width: 520px) {
  .nav {
    font-size: 14px;
  }

  .wide {
    display: none;
  }

  .logo {
    gap: 8px;
  }

  nav {
    gap: 16px;
  }
}

@media (max-width: 360px) {
  .logo {
    font-size: 15px;
  }

  nav {
    gap: 11px;
  }
}
</style>
