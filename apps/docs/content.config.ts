import { fileURLToPath } from 'node:url'
import { defineCollection, defineContentConfig, z } from '@nuxt/content'

/**
 * The pages of the docs are the `docs` collection of Docus. This adds the releases to it, as data:
 * they are parts of `/changelog`, so nothing should list or link to one as a page.
 */
export default defineContentConfig({
  collections: {
    releases: defineCollection({
      type: 'data',
      source: { cwd: fileURLToPath(new URL('changelog', import.meta.url)), include: '*.md' },
      schema: z.object({
        // The parsed Markdown. An object, so that it is stored and read as JSON.
        body: z.object({ type: z.literal('minimark'), value: z.array(z.any()) }),
        date: z.string(),
        description: z.string(),
        title: z.string(),
        version: z.string(),
      }),
    }),
  },
})
