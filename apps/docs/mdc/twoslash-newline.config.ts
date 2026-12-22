import { defineConfig } from '@nuxtjs/mdc/config'
import type { Element, ElementContent, Text } from 'hast'

/** The lines whose newline is off while Twoslash runs. */
let pending: Text[] = []

const lastText = (node: ElementContent | undefined): Text | undefined => {
  if (node?.type === 'text') {
    return node
  }

  return node?.type === 'element' ? lastText(node.children.at(-1)) : undefined
}

/**
 * Keeps the hover of the last token of a line.
 *
 * MDC ends the last text of each line with "\n". Twoslash then looks for its targets by their
 * length, so the one that ends a line no longer matches and loses its hover. This takes the newline
 * off before Twoslash runs, and puts it back after.
 */
export default defineConfig({
  shiki: {
    transformers: [
      {
        name: 'outbox:twoslash-line-end',
        code(code: Element) {
          pending = []

          for (const line of code.children) {
            const text = line.type === 'element' ? lastText(line.children.at(-1)) : undefined

            if (text && text.value.length > 1 && text.value.endsWith('\n')) {
              text.value = text.value.slice(0, -1)
              pending.push(text)
            }
          }
        },
        pre() {
          for (const text of pending) {
            text.value += '\n'
          }

          pending = []
        },
      },
    ],
  },
})
