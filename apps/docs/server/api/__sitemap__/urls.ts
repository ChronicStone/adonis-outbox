import { queryCollection } from '@nuxt/content/server'

/** Replaces the one of Docus, which expects a landing page written in Markdown. */
export default defineSitemapEventHandler(async (event) => {
  // The titles of the sidebar sections live in the same collection as the pages.
  const pages = await queryCollection(event, 'docs')
    .where('path', 'NOT LIKE', '%/.navigation')
    .all()

  return [{ loc: '/' }, { loc: '/changelog' }, ...pages.map(({ path }) => ({ loc: path }))]
})
