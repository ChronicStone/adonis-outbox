import { addTemplate, addTypeTemplate, defineNuxtModule } from '@nuxt/kit'
import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import typescript from 'shiki/langs/typescript.mjs'
import type { Snippet } from '../highlight/snippets'
import { snippets } from '../highlight/snippets'
import { outboxTheme } from '../highlight/theme'

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Highlights the landing page glimpses at build time, so no highlighter ships to the browser. */
export default defineNuxtModule({
  meta: { name: 'landing-snippets' },
  async setup() {
    const highlighter = await createHighlighterCore({
      engine: createJavaScriptRegexEngine(),
      langs: [typescript],
      themes: [outboxTheme],
    })

    const paint = ({ code, underline = [] }: Snippet) =>
      highlighter.codeToTokensBase(code, { lang: 'typescript', theme: 'outbox-dark' }).map((line) =>
        line
          .map(({ color, content }) => {
            const word = content.trim()
            // Shiki keeps the space before a word in its token. The underline must not cover it.
            const space = content.slice(0, content.indexOf(word))
            const mark = underline.includes(word) ? ' class="tx"' : ''
            const text = escapeHtml(content.slice(space.length))

            return `${space}<span${mark} style="color:${color}">${text}</span>`
          })
          .join(''),
      )

    const painted = Object.fromEntries(
      Object.entries(snippets).map(([name, snippet]) => [
        name,
        { code: snippet.code, lines: paint(snippet) },
      ]),
    )

    addTemplate({
      filename: 'snippets.mjs',
      getContents: () => `export const snippets = ${JSON.stringify(painted)}`,
      write: true,
    })
    addTypeTemplate({
      filename: 'types/snippets.d.ts',
      getContents: () => `declare module '#build/snippets.mjs' {
  export const snippets: Record<
    ${Object.keys(snippets)
      .map((name) => `'${name}'`)
      .join(' | ')},
    { code: string; lines: string[] }
  >
}
`,
    })
  },
})
