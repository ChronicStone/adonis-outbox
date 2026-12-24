import { inject } from '@vercel/analytics'

// Not the Nuxt module of the package: it counts a click on an anchor as a new page view.
export default defineNuxtPlugin(() => {
  inject()
})
