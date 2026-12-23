import { randomUUID } from 'node:crypto'
import { OutboxError } from './errors.js'

/** What an operator last said of a switch. */
export interface SwitchRecord {
  /** Null once reset: the switch follows its default again. */
  enabled: boolean | null
  /** The switch follows its default again from then on. */
  until?: Date | null
  reason?: string | null
  actorId?: string | null
  updatedAt?: Date | null
  /** Changes with each write, so two operators cannot overwrite each other without knowing. */
  revision?: string | null
}

/** What a store says of one switch: a plain answer, nothing of its own, or a whole record. */
export type SwitchReadValue = boolean | 'default' | SwitchRecord

export interface SwitchReadOptions {
  /** Aborted once nobody waits for the answer anymore. */
  signal: AbortSignal
}

/** Where the state of the switches is kept. */
export interface SwitchStore<TKey extends string = string> {
  /** Names the store to an operator. Defaults to `custom`. */
  readonly source?: string
  /**
   * Answers for every key it is asked, with `default` for a switch nobody touched. A key left out
   * counts as unavailable, never as its default.
   */
  read: (
    keys: readonly TKey[],
    options: SwitchReadOptions,
  ) => Promise<ReadonlyMap<TKey, SwitchReadValue>>
}

export interface SwitchWriteInput {
  enabled: boolean | null
  reason: string
  until?: Date | null
  actorId?: string | null
  /**
   * The revision the operator saw, or null when they saw no record. Any other one is refused with
   * `E_SWITCH_CONFLICT`. Left out, the last write wins.
   */
  ifRevision?: string | null
}

/** A store that operators can change through the outbox. */
export interface WritableSwitchStore<TKey extends string = string> extends SwitchStore<TKey> {
  /** Checks `ifRevision` and writes in one atomic step, then answers with what is stored. */
  write: (key: TKey, change: SwitchWriteInput) => Promise<SwitchRecord>
}

export const isWritableSwitchStore = <TKey extends string>(
  store: SwitchStore<TKey>,
): store is WritableSwitchStore<TKey> => 'write' in store && typeof store.write === 'function'

export interface MemorySwitchStore<TKey extends string = string> extends WritableSwitchStore<TKey> {
  /** A copy of every record, for assertions. */
  snapshot: () => Map<TKey, SwitchRecord>
  /** Forgets every record, so each switch follows its default. */
  clear: () => void
}

/** The switches that were given a value, by key. */
const givenEntries = <TKey extends string, TValue>(values: Partial<Record<TKey, TValue>>) =>
  // SAFETY: the entries of the object, whose keys are `TKey`, once those left out are gone.
  Object.entries(values).filter(([, value]) => value !== undefined) as [TKey, TValue][]

/** A store without a database, for tests or for a process that is alone. */
export const createMemorySwitchStore = <TKey extends string = string>(
  initial: Partial<Record<TKey, boolean>> = {},
): MemorySwitchStore<TKey> => {
  const records = new Map<TKey, SwitchRecord>(
    givenEntries<TKey, boolean>(initial).map(([key, enabled]) => [
      key,
      {
        enabled,
        until: null,
        reason: null,
        actorId: null,
        updatedAt: null,
        revision: randomUUID(),
      },
    ]),
  )

  return {
    source: 'memory',
    read: (keys) =>
      Promise.resolve(
        new Map(
          keys.map((key) => {
            const record = records.get(key)

            return [key, record ? { ...record } : 'default']
          }),
        ),
      ),
    write: (key, change) =>
      Promise.try(() => {
        const current = records.get(key)
        const { ifRevision } = change

        if (ifRevision !== undefined && ifRevision !== (current?.revision ?? null)) {
          throw new OutboxError(`The switch ${key} was changed in the meantime.`, {
            code: 'E_SWITCH_CONFLICT',
            status: 409,
          })
        }

        const record: SwitchRecord = {
          enabled: change.enabled,
          until: change.until ?? null,
          reason: change.reason,
          actorId: change.actorId ?? null,
          updatedAt: new Date(),
          revision: randomUUID(),
        }

        records.set(key, record)

        return { ...record }
      }),
    snapshot: () => new Map([...records].map(([key, record]) => [key, { ...record }])),
    clear: () => records.clear(),
  }
}

const readOnlyStore = <TKey extends string>(
  source: string,
  values: ReadonlyMap<TKey, boolean>,
): SwitchStore<TKey> => ({
  source,
  read: (keys) => Promise.resolve(new Map(keys.map((key) => [key, values.get(key) ?? 'default']))),
})

/** Switches fixed in the code. One left out follows its default. */
export const createStaticSwitchStore = <TKey extends string = string>(
  values: Partial<Record<TKey, boolean>> = {},
): SwitchStore<TKey> => readOnlyStore('static', new Map(givenEntries<TKey, boolean>(values)))

const ENV_VALUES = new Map([
  ['true', true],
  ['1', true],
  ['false', false],
  ['0', false],
])

const envRefusal = (key: string, problem: string) =>
  new OutboxError(`The switch ${key} ${problem}. Give it \`true\`, \`false\`, \`1\` or \`0\`.`, {
    code: 'E_OUTBOX_OPTIONS',
  })

/**
 * Switches read from the environment, once, when the store is made:
 *
 * ```ts
 * createEnvSwitchStore({ mailer: process.env.MAILER_ENABLED })
 * ```
 *
 * A value given as `undefined` follows the default of its switch, unless `requireAll` refuses it. A
 * value that is neither true nor false is refused at once, so a typo never runs a task.
 */
export const createEnvSwitchStore = <TKey extends string = string>(
  values: Partial<Record<TKey, boolean | string | undefined>>,
  options: { requireAll?: boolean } = {},
): SwitchStore<TKey> => {
  const parsed = new Map<TKey, boolean>()

  // SAFETY: the keys of the object are `TKey`.
  for (const key of Object.keys(values) as TKey[]) {
    const value = values[key]

    if (value === undefined) {
      if (options.requireAll) {
        throw envRefusal(key, 'has no value')
      }

      continue
    }

    const enabled = ENV_VALUES.get(String(value).trim().toLowerCase())

    if (enabled === undefined) {
      throw envRefusal(key, `cannot be ${JSON.stringify(value)}`)
    }

    parsed.set(key, enabled)
  }

  return readOnlyStore('env', parsed)
}
