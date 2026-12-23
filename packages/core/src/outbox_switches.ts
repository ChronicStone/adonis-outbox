import { assertSwitchReadTimeout, runAfterCommit } from './config.js'
import { resolveOutboxOptions } from './constants.js'
import type { OutboxOptions } from './constants.js'
import { OutboxError } from './errors.js'
import { noop } from './noop.js'
import { kindsBySwitch } from './switch_keys.js'
import { createMemorySwitchStore, isWritableSwitchStore } from './switch_store.js'
import type {
  MemorySwitchStore,
  SwitchReadValue,
  SwitchRecord,
  SwitchStore,
} from './switch_store.js'
import type { SwitchDefault, SwitchDefinition } from './switches.js'
import { resolveTelemetry } from './telemetry.js'
import type { OutboxTelemetry } from './telemetry.js'
import { switchChangeChannel } from './tracing.js'
import type { SwitchChangeMessage } from './tracing.js'
import type { AnyTaskRegistry } from './types.js'

/** `unavailable` when the store did not say. Its kinds are then held, or follow `switchOnError`. */
export type SwitchEffectiveState = 'enabled' | 'disabled' | 'unavailable'

/** A switch as it is now. */
export interface SwitchStatus<TKey extends string = string> {
  key: TKey
  /** Null when the switch is unavailable. */
  enabled: boolean | null
  state: SwitchEffectiveState
  default: SwitchDefault
  description: string | null
  /** Whether something else than its default decides. */
  overridden: boolean
  override: boolean | null
  /** When the override ends by itself. */
  until: Date | null
  /** Who last changed it, when and why. They stay once the override ended. */
  reason: string | null
  actorId: string | null
  updatedAt: Date | null
  revision: string | null
  /** The kinds it holds while it is off. */
  kinds: string[]
  source: string
  writable: boolean
}

export interface SwitchMutationInput {
  reason: string
  actorId?: string | null
  /** The switch follows its default again from then on. */
  until?: Date | null
  /** The `revision` the operator saw. A switch changed since is refused with `E_SWITCH_CONFLICT`. */
  ifRevision?: string | null
}

export interface SwitchResetInput {
  reason: string
  actorId?: string | null
  /** The `revision` the operator saw. A switch changed since is refused with `E_SWITCH_CONFLICT`. */
  ifRevision?: string | null
}

export type SwitchChangeAction = 'enable' | 'disable' | 'reset'

export interface SwitchChangeContext<TKey extends string = string> {
  key: TKey
  action: SwitchChangeAction
  /** The switch once changed. */
  status: SwitchStatus<TKey>
  now: Date
}

export interface OutboxSwitchesConfig<TKey extends string = string> {
  /** The `definitions` of `defineSwitches`. */
  definitions: Readonly<Record<TKey, SwitchDefinition>>
  store: SwitchStore<any>
  /** Says which kinds each switch holds. */
  registry?: AnyTaskRegistry
  /**
   * Tells the workers that a switch changed, by notifying `SWITCHES_NOTIFY_PAYLOAD` on their
   * channel. Without it, they notice once `switchCacheMs` is over.
   */
  notify?: () => Promise<void>
  options?: Partial<OutboxOptions>
  telemetry?: Partial<OutboxTelemetry<any>>
  /** Runs once a change is stored. An error there is only logged. */
  onChanged?: (context: SwitchChangeContext<TKey>) => void | Promise<void>
}

/** What a read of the switches found. */
export interface SwitchSnapshot<TKey extends string = string> {
  /** One for each key asked, in the same order. */
  statuses: SwitchStatus<TKey>[]
  /** Why some of them are unavailable, or null when none is. */
  error: OutboxError | null
}

/** What comes from the store. The rest of a status is known without it. */
type SwitchReading = Pick<
  SwitchStatus,
  | 'actorId'
  | 'enabled'
  | 'overridden'
  | 'override'
  | 'reason'
  | 'revision'
  | 'state'
  | 'until'
  | 'updatedAt'
>

const NOTHING_KNOWN = {
  overridden: false,
  override: null,
  until: null,
  reason: null,
  actorId: null,
  updatedAt: null,
  revision: null,
} as const

const stateOf = (enabled: boolean): SwitchDefault => (enabled ? 'enabled' : 'disabled')

/** What a stored value says at `now`. An override that ended leaves the default. */
const readingOf = (
  value: SwitchReadValue | undefined,
  declared: SwitchDefault,
  now: Date,
): SwitchReading => {
  // The store was asked and said nothing. Its default could run what an operator stopped.
  if (value === undefined) {
    return { ...NOTHING_KNOWN, enabled: null, state: 'unavailable' }
  }

  if (value === 'default') {
    return { ...NOTHING_KNOWN, enabled: declared === 'enabled', state: declared }
  }

  const record: SwitchRecord = value === true || value === false ? { enabled: value } : value
  const until = record.until ?? null
  const ended = until !== null && until.getTime() <= now.getTime()
  const override = ended ? null : record.enabled
  const enabled = override ?? declared === 'enabled'

  return {
    enabled,
    state: stateOf(enabled),
    overridden: override !== null,
    override,
    until: override === null ? null : until,
    reason: record.reason ?? null,
    actorId: record.actorId ?? null,
    updatedAt: record.updatedAt ?? null,
    revision: record.revision ?? null,
  }
}

/** What a status read earlier says at `now`: its override may have ended since. */
export const switchStateAt = (
  status: Pick<SwitchStatus, 'default' | 'state' | 'until'>,
  now: Date,
): SwitchEffectiveState =>
  status.until !== null && status.until.getTime() <= now.getTime() ? status.default : status.state

const unavailable = (message: string, cause?: unknown) =>
  new OutboxError(message, { code: 'E_SWITCH_UNAVAILABLE', status: 503, cause })

const invalidInput = (message: string) =>
  new OutboxError(message, { code: 'E_SWITCH_INVALID_INPUT', status: 422 })

const assertChange = ({ reason, until }: SwitchMutationInput, now: Date) => {
  // An HTTP body may well have no reason, whatever the type says.
  if (!reason?.trim()) {
    throw invalidInput('A switch is only changed for a `reason`.')
  }

  if (until === undefined || until === null) {
    return
  }

  // Written so that an invalid date is refused too.
  if (!(until instanceof Date && until.getTime() > now.getTime())) {
    throw invalidInput('`until` must be a date in the future.')
  }
}

/**
 * Reads the switches of an application, and lets operators change them when their store can be
 * written.
 *
 * A switch that is off holds the tasks of its kinds: they stay queued, and run once it is on again.
 * `TWritable` says whether the store can be written, when that is known before running.
 */
export class OutboxSwitches<TKey extends string = string, TWritable extends boolean = boolean> {
  readonly definitions: Readonly<Record<TKey, SwitchDefinition>>

  private readonly config: OutboxSwitchesConfig<TKey>
  private readonly options: OutboxOptions
  private readonly telemetry: OutboxTelemetry<any>
  private readonly kinds: ReadonlyMap<string, readonly string[]>
  /** Another one than the store of `config` between `fake` and `restore`. */
  private store: SwitchStore<TKey>

  constructor(config: OutboxSwitchesConfig<TKey>) {
    this.config = config
    this.definitions = config.definitions
    this.options = resolveOutboxOptions(config.options)
    assertSwitchReadTimeout(this.options)
    this.telemetry = resolveTelemetry(config.telemetry)
    this.kinds = kindsBySwitch(config.registry ?? {})
    this.store = config.store
  }

  /** Whether `enable`, `disable` and `reset` work, which depends on the store. */
  get writable(): TWritable {
    // SAFETY: whoever gave a `TWritable` said this of the store. A fake one can always be written.
    return isWritableSwitchStore(this.store) as TWritable
  }

  /** Every switch, read afresh. One the store leaves out is `unavailable`. */
  async list(options: { now?: Date } = {}): Promise<SwitchStatus<TKey>[]> {
    return await this.read(this.keys(), options)
  }

  /** One switch, read afresh. */
  async get(key: TKey, options: { now?: Date } = {}): Promise<SwitchStatus<TKey>> {
    this.assertKnown(key)

    const [status] = await this.read([key], options)

    if (!status) {
      throw unavailable(`The switch ${key} could not be read.`)
    }

    return status
  }

  /** Whether the switch is on. Throws rather than guess when it cannot be read. */
  async isEnabled(key: TKey, options: { now?: Date } = {}): Promise<boolean> {
    const status = await this.get(key, options)

    if (status.enabled === null) {
      throw unavailable(`The switch ${key} is unknown to its store (${status.source}).`)
    }

    return status.enabled
  }

  /** Turns the switch on, whatever its default, for good or until a date. */
  async enable(key: TKey, input: SwitchMutationInput): Promise<SwitchStatus<TKey>> {
    return await this.change(key, 'enable', input)
  }

  /** Turns the switch off, for good or until a date. What already runs is not interrupted. */
  async disable(key: TKey, input: SwitchMutationInput): Promise<SwitchStatus<TKey>> {
    return await this.change(key, 'disable', input)
  }

  /** Lets the switch follow its default again. */
  async reset(key: TKey, input: SwitchResetInput): Promise<SwitchStatus<TKey>> {
    return await this.change(key, 'reset', { ...input, until: null })
  }

  /** Has the workers read the switches again now, after a change made straight in the store. */
  async refresh(): Promise<void> {
    await this.config.notify?.()
  }

  /**
   * Keeps the switches in memory instead of their store until `restore`, for a test, and returns
   * that memory. Called again, it starts from a new one.
   */
  fake(initial: Partial<Record<TKey, boolean>> = {}): MemorySwitchStore<TKey> {
    const memory = createMemorySwitchStore<TKey>(initial)

    this.store = memory

    return memory
  }

  /** Goes back to the real store after `fake`. Does nothing without it. */
  restore(): void {
    this.store = this.config.store
  }

  /**
   * The switches for whoever goes on without them, as the worker and the overview do: a store that
   * fails makes them `unavailable` instead of throwing.
   */
  async resolveSnapshot(
    options: { keys?: readonly TKey[]; now?: Date; signal?: AbortSignal } = {},
  ): Promise<SwitchSnapshot<TKey>> {
    const { keys = this.keys(), now = new Date() } = options

    try {
      const statuses = await this.read(keys, options)
      const missing = statuses.filter((status) => status.state === 'unavailable')

      return {
        statuses,
        error:
          missing.length > 0
            ? unavailable(
                `The switch store (${this.source()}) says nothing of ${missing.map(({ key }) => key).join(', ')}.`,
              )
            : null,
      }
    } catch (error) {
      return {
        statuses: keys.map((key) => this.statusOf(key, undefined, now)),
        error:
          error instanceof OutboxError ? error : unavailable('No switch could be read.', error),
      }
    }
  }

  private async read(
    keys: readonly TKey[],
    options: { now?: Date; signal?: AbortSignal },
  ): Promise<SwitchStatus<TKey>[]> {
    if (keys.length === 0) {
      return []
    }

    try {
      const values = await this.readStore(keys, options.signal)
      const now = options.now ?? new Date()

      return keys.map((key) => this.statusOf(key, values.get(key), now))
    } catch (error) {
      throw unavailable(
        `The switches could not be read from their store (${this.source()}).`,
        error,
      )
    }
  }

  /** Never waits longer than `switchReadTimeoutMs`, even for a store that ignores its signal. */
  private async readStore(keys: readonly TKey[], signal: AbortSignal | undefined) {
    const { switchReadTimeoutMs } = this.options
    const giveUp = new AbortController()
    const aborted: PromiseWithResolvers<never> = Promise.withResolvers()

    // The store may throw before anything waits for this one.
    aborted.promise.catch(noop)

    const abort = (reason: Error) => {
      aborted.reject(reason)
      giveUp.abort(reason)
    }

    const onAbort = () => abort(signal?.reason)

    const timer = setTimeout(
      () => abort(new Error(`The switch store did not answer within ${switchReadTimeoutMs} ms.`)),
      switchReadTimeoutMs,
    )

    signal?.addEventListener('abort', onAbort, { once: true })

    if (signal?.aborted) {
      onAbort()
    }

    try {
      return await Promise.race([aborted.promise, this.store.read(keys, { signal: giveUp.signal })])
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  private async change(
    key: TKey,
    action: SwitchChangeAction,
    input: SwitchMutationInput,
  ): Promise<SwitchStatus<TKey>> {
    this.assertKnown(key)

    const { store } = this

    if (!isWritableSwitchStore(store)) {
      throw new OutboxError(`The switches are read-only: their store is ${this.source()}.`, {
        code: 'E_SWITCH_READ_ONLY',
        status: 405,
      })
    }

    const now = new Date()

    assertChange(input, now)

    const actorId = input.actorId ?? null
    const message: SwitchChangeMessage = { key, action, actorId, reason: input.reason }

    const status = await switchChangeChannel.tracePromise(async () => {
      const record = await store.write(key, {
        enabled: action === 'reset' ? null : action === 'enable',
        reason: input.reason,
        until: input.until ?? null,
        actorId,
        ifRevision: input.ifRevision,
      })

      const changed = this.statusOf(key, record, now)

      message.status = changed

      return changed
    }, message)

    await this.wakeWorkers(key)

    const { onChanged } = this.config

    if (onChanged) {
      await runAfterCommit(
        this.telemetry,
        { hook: 'onSwitchChanged', fields: { switch: key, action } },
        () => onChanged({ key, action, status, now }),
      )
    }

    return status
  }

  /** The change is already stored, so a failure must not make the operator repeat it. */
  private async wakeWorkers(key: TKey) {
    try {
      await this.refresh()
    } catch (error) {
      this.telemetry.log({
        level: 'warn',
        message:
          'Workers were not told that a switch changed: they notice at their next read of the switches.',
        error: this.telemetry.sanitizeError(error),
        fields: { switch: key },
      })
    }
  }

  private statusOf(key: TKey, value: SwitchReadValue | undefined, now: Date): SwitchStatus<TKey> {
    const definition = this.definitions[key]
    const declared = definition?.default ?? 'enabled'

    return {
      key,
      ...readingOf(value, declared, now),
      default: declared,
      description: definition?.description ?? null,
      kinds: [...(this.kinds.get(key) ?? [])],
      source: this.source(),
      writable: this.writable,
    }
  }

  private source() {
    return this.store.source ?? 'custom'
  }

  private keys() {
    // SAFETY: the definitions are keyed by `TKey`.
    return Object.keys(this.definitions) as TKey[]
  }

  private assertKnown(key: TKey) {
    if (!Object.hasOwn(this.definitions, key)) {
      throw new OutboxError(`No switch is defined as ${key}.`, {
        code: 'E_SWITCH_UNKNOWN',
        status: 404,
      })
    }
  }
}

/** What any `OutboxSwitches` can do, whatever its store. */
export type SwitchQueries<TKey extends string = string> = Pick<
  OutboxSwitches<TKey, boolean>,
  'definitions' | 'fake' | 'get' | 'isEnabled' | 'list' | 'refresh' | 'restore'
>

/** What takes a store that can be written. */
export type SwitchCommands<TKey extends string = string> = Pick<
  OutboxSwitches<TKey, true>,
  'disable' | 'enable' | 'reset'
>

/**
 * The switches as application code sees them. When only running tells whether the store can be
 * written, `if (switches.writable)` comes before a change.
 */
export type OutboxSwitchesHandle<
  TKey extends string = string,
  TWritable extends boolean = boolean,
> = SwitchQueries<TKey> &
  (TWritable extends true
    ? { readonly writable: true } & SwitchCommands<TKey>
    : { readonly writable: false })
