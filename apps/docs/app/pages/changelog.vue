<script setup lang="ts">
const description = 'What changed in each release of adonis-outbox, and what to do to upgrade.'

useSeoMeta({ description, ogDescription: description, ogTitle: 'Changelog', title: 'Changelog' })

const { data } = await useAsyncData('changelog', () => queryCollection('releases').all())

// "0.10.0" comes after "0.9.0".
const releases = computed(() =>
  (data.value ?? []).toSorted((a, b) =>
    b.version.localeCompare(a.version, 'en', { numeric: true }),
  ),
)

const day = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' })
const formatDay = (date: string) => day.format(new Date(date))

const feed = useTemplateRef('feed')
const reading = ref<string>()
const current = computed(() => reading.value ?? releases.value[0]?.version)

onMounted(() => {
  const visible = new Set<string>()

  const seen = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        const version = target.id.slice(1)

        if (isIntersecting) {
          visible.add(version)
        } else {
          visible.delete(version)
        }
      }

      reading.value =
        releases.value.find(({ version }) => visible.has(version))?.version ?? reading.value
    },
    // The upper part of the screen, under the header.
    { rootMargin: '-110px 0px -60% 0px' },
  )

  for (const release of feed.value?.querySelectorAll('article') ?? []) {
    seen.observe(release)
  }

  onBeforeUnmount(() => seen.disconnect())
})
</script>

<template>
  <UContainer class="changelog">
    <header class="intro">
      <h1>Changelog</h1>
      <p>{{ description }}</p>
    </header>
    <nav class="rail" aria-label="Versions">
      <a
        v-for="{ date, version } in releases"
        :key="version"
        :href="`#v${version}`"
        :aria-current="version === current ? 'true' : undefined"
      >
        <span class="version">v{{ version }}</span>
        <time :datetime="date">{{ formatDay(date) }}</time>
      </a>
    </nav>
    <div ref="feed" class="feed">
      <article v-for="release in releases" :id="`v${release.version}`" :key="release.version">
        <p class="stamp">
          <a class="version" :href="`#v${release.version}`">v{{ release.version }}</a>
          <time :datetime="release.date">{{ formatDay(release.date) }}</time>
        </p>
        <h2>{{ release.title }}</h2>
        <ContentRenderer :value="release" />
        <p class="more">
          <a
            :href="`https://github.com/ChronicStone/adonis-outbox/releases/tag/adonis-outbox%40${release.version}`"
            >Release on GitHub</a
          >
        </p>
      </article>
    </div>
  </UContainer>
</template>

<style scoped>
.changelog {
  display: grid;
  grid-template-columns: 200px minmax(0, 760px);
  column-gap: 88px;
  padding-block: 72px 120px;
}

.intro {
  grid-column: 2;
  padding-bottom: 56px;
}

.intro h1 {
  font-size: 44px;
  line-height: 1.08;
  letter-spacing: -0.04em;
  color: var(--text);
}

.intro p {
  margin-top: 14px;
  font-size: 18px;
  line-height: 28px;
  color: var(--muted);
}

.rail {
  grid-column: 1;
  grid-row: 1 / span 2;
  position: sticky;
  top: calc(var(--ui-header-height) + 40px);
  align-self: start;
  margin-top: 8px;
  border-left: 1px solid var(--hair);
}

.rail a {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-left: -1px;
  padding: 7px 0 7px 18px;
  border-left: 1px solid transparent;
  font-size: 13px;
  line-height: 20px;
  color: var(--quiet);
  transition: color 0.2s;
}

.rail a:hover,
.rail [aria-current] {
  color: var(--text);
}

.rail [aria-current] {
  border-color: #fff;
}

.rail time {
  color: var(--quiet);
}

.version {
  font-family: var(--font-mono);
}

.feed {
  grid-column: 2;
}

article {
  padding-block: 40px 56px;
  border-top: 1px solid var(--hair);
  scroll-margin-top: var(--ui-header-height);
}

.stamp {
  display: flex;
  gap: 14px;
  font-size: 14px;
  line-height: 22px;
  color: var(--quiet);
}

.stamp .version {
  color: var(--text);
}

article h2 {
  margin: 8px 0 20px;
  font-size: 28px;
  line-height: 36px;
  color: var(--text);
}

article :deep(h3) {
  margin: 36px 0 12px;
  font-size: 18px;
  line-height: 26px;
}

article :deep(:is(p, li)) {
  line-height: 27px;
}

.more {
  margin-top: 32px;
  font-size: 14px;
  color: var(--quiet);
}

.more a {
  text-decoration: underline;
  text-decoration-color: var(--hair-2);
  text-underline-offset: 4px;
  transition: color 0.2s;
}

.more a:hover {
  color: var(--text);
}

@media (max-width: 999px) {
  .changelog {
    display: block;
    padding-block: 40px 72px;
  }

  .intro {
    padding-bottom: 36px;
  }

  .intro h1 {
    font-size: 36px;
  }

  .intro p {
    font-size: 17px;
    line-height: 27px;
  }

  /* Each release already carries its version and date. */
  .rail {
    display: none;
  }

  article {
    padding-block: 32px 40px;
  }

  article h2 {
    font-size: 24px;
    line-height: 32px;
  }
}
</style>
