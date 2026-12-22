const CUT = '// ---cut---\n'

interface NodeProps {
  code?: string
  meta?: string
}

/** A node of the parsed page: its text, or `[tag, props, ...children]`. */
type PageNode = string | [tag: string, props: NodeProps, ...children: PageNode[]]

const cleaned = (node: PageNode) => {
  if (!Array.isArray(node)) {
    return
  }

  const [tag, props, ...children] = node

  if (tag === 'pre' && props.code?.includes(CUT)) {
    props.code = props.code.slice(props.code.indexOf(CUT) + CUT.length)
    props.meta = props.meta?.replace('twoslash', '').trim() || undefined
  }

  for (const child of children) {
    cleaned(child)
  }
}

/**
 * Removes the setup of the Twoslash blocks, above `// ---cut---`, from what is copied and from the
 * raw Markdown of the page.
 */
export const withoutSetup = (page: { value?: PageNode[] }) => {
  for (const node of page.value ?? []) {
    cleaned(node)
  }
}
