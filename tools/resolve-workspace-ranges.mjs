/**
 * `changeset publish` calls `npm publish` in a Bun workspace, and npm uploads `workspace:` ranges
 * as they are, which makes the published packages impossible to install. This rewrites them to
 * real versions first. It edits the package manifests in place, so run it only in a release job.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

const packagesDir = new URL('../packages/', import.meta.url)

const manifests = readdirSync(packagesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    const url = new URL(`${entry.name}/package.json`, packagesDir)

    return { url, json: JSON.parse(readFileSync(url, 'utf-8')) }
  })

const versions = new Map(manifests.map(({ json }) => [json.name, json.version]))

// Without a changeset, `changeset publish` would release the placeholder version for good.
const unversioned = manifests.filter(({ json }) => json.version === '0.0.0')

if (unversioned.length > 0) {
  const names = unversioned.map(({ json }) => json.name).join(', ')

  throw new Error(`Refusing to publish version 0.0.0 of ${names}. Run "changeset version" first.`)
}

for (const { url, json } of manifests) {
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, range] of Object.entries(json[field] ?? {})) {
      if (!range.startsWith('workspace:')) {
        continue
      }

      const version = versions.get(name)

      if (!version) {
        throw new Error(`${json.name}: ${name} is not a workspace package`)
      }

      const wanted = range.slice('workspace:'.length)

      if (wanted === '*') {
        json[field][name] = version
      } else if (wanted === '^' || wanted === '~') {
        json[field][name] = `${wanted}${version}`
      } else {
        json[field][name] = wanted
      }
    }
  }

  writeFileSync(url, `${JSON.stringify(json, null, 2)}\n`)
}
