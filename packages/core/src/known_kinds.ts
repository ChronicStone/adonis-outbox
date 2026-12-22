import { OutboxError } from './errors.js'

/** Throws on a kind the registry does not have: a mistyped one would otherwise never run, without a word. */
export const assertKnownKinds = <TRegistry extends object>(
  registry: TRegistry,
  kinds: readonly string[],
) => {
  const unknown = new Set(kinds.filter((kind) => !Object.hasOwn(registry, kind)))

  if (unknown.size > 0) {
    throw new OutboxError(`No task kind is registered as ${[...unknown].join(', ')}.`, {
      code: 'E_TASK_KIND_UNKNOWN',
    })
  }
}
