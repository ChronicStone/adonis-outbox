<script setup lang="ts">
import '../assets/landing.css'

definePageMeta({ footer: false, header: false, layout: false })

const site = useSiteConfig()

const description =
  'Background tasks inside your Postgres transaction. Zero Redis, zero lost writes, typed end to end. A transactional outbox for AdonisJS 7.'

useSeoMeta({
  description,
  ogDescription: description,
  ogImage: `${site.url}/og.png`,
  ogImageHeight: 1200,
  ogImageWidth: 2400,
  ogTitle: 'Jobs that commit with your data',
  ogType: 'website',
  title: 'Jobs that commit with your data',
  twitterCard: 'summary_large_image',
})

const root = useTemplateRef('root')
const live = ref(false)

onMounted(() => {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in')
          seen.unobserve(entry.target)
        }
      }
    },
    { rootMargin: '0px 0px -10% 0px' },
  )

  for (const element of root.value?.querySelectorAll('[data-reveal]') ?? []) {
    // What is already on screen stays put.
    if (element.getBoundingClientRect().top < innerHeight) {
      element.classList.add('in')
    }

    seen.observe(element)
  }

  live.value = true
  onBeforeUnmount(() => seen.disconnect())
})
</script>

<template>
  <div ref="root" class="landing" :class="{ live }">
    <LandingNav />
    <main>
      <LandingHero />
      <LandingAtomic />
      <LandingTyped />
      <LandingReliability />
      <LandingFeatures />
      <LandingClosing />
    </main>
    <LandingFooter />
  </div>
</template>
