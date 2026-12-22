/** Without a changeset, `changeset publish` would release the placeholder version for good. */
import { readFileSync } from 'node:fs'

const manifest = new URL('../packages/adonis/package.json', import.meta.url)
const { name, version } = JSON.parse(readFileSync(manifest, 'utf-8'))

if (version === '0.0.0') {
  throw new Error(`Refusing to publish version 0.0.0 of ${name}. Run "changeset version" first.`)
}
