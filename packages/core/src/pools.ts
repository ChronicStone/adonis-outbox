import { assertKnownKinds } from './known_kinds.js'
import type { TaskKind } from './types.js'

/** Leaves `kinds` to the workers that announce `lane`, for as long as one of them is online. */
export interface LaneDeferral<TKind extends string = string> {
  lane: string
  kinds: readonly TKind[]
}

export interface WorkerKinds<TRegistry> {
  /** The kinds this worker claims. */
  kinds: Partial<TRegistry>
  deferWhenOnline: LaneDeferral<TaskKind<TRegistry>>[]
}

/**
 * The kinds one worker claims.
 *
 * `only` makes a specialized worker, `exclude` leaves kinds to others for good, and
 * `deferWhenOnline` leaves them only while a worker of that lane is seen. Deferrals are cut down
 * to the kinds the worker claims.
 */
export const resolveWorkerKinds = <TRegistry extends object>(
  registry: TRegistry,
  options: {
    only?: readonly TaskKind<TRegistry>[]
    exclude?: readonly TaskKind<TRegistry>[]
    deferWhenOnline?: readonly LaneDeferral<TaskKind<TRegistry>>[]
  } = {},
): WorkerKinds<TRegistry> => {
  assertKnownKinds(registry, options.only ?? [])

  const only = options.only ? new Set<string>(options.only) : null
  const exclude = new Set<string>(options.exclude)
  const claimed = (kind: string) => (!only || only.has(kind)) && !exclude.has(kind)

  return {
    kinds: pickKinds(registry, claimed),
    deferWhenOnline: (options.deferWhenOnline ?? []).flatMap(({ lane, kinds }) => {
      const deferred = kinds.filter((kind) => Object.hasOwn(registry, kind) && claimed(kind))

      return deferred.length > 0 ? [{ lane, kinds: deferred }] : []
    }),
  }
}

const pickKinds = <TRegistry extends object>(
  registry: TRegistry,
  keep: (kind: string) => boolean,
): Partial<TRegistry> =>
  // SAFETY: every entry left comes from the registry, under its own key.
  Object.fromEntries(Object.entries(registry).filter(([kind]) => keep(kind))) as Partial<TRegistry>
