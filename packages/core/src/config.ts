import type { DeliveryStore, OutboxAdapter } from './adapter.js'
import { resolveOutboxOptions } from './constants.js'
import type { OutboxOptions } from './constants.js'
import type { DeliveryDefaults } from './delivery_runner.js'
import { OutboxError, toError } from './errors.js'
import { newHandler, TaskHandlers } from './handlers.js'
import type { OutboxLifecycleHooks } from './hooks.js'
import type { JsonRecord } from './json.js'
import type { OutboxSwitches } from './outbox_switches.js'
import { nextClockRun } from './schedule.js'
import { kindsBySwitch } from './switch_keys.js'
import { resolveTelemetry } from './telemetry.js'
import type { OutboxTelemetry } from './telemetry.js'
import type {
  AnyOutboxTaskFor,
  AnyTaskRegistry,
  HandlerResolver,
  OutboxTask,
  TaskClock,
  TaskExtraColumns,
} from './types.js'

/** What the services of one outbox share. */
export interface OutboxConfig<
  TRegistry extends AnyTaskRegistry = AnyTaskRegistry,
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
  TSettledTxResult = any,
  TReclaimedTxResult = any,
  TDelivery = any,
> {
  /** Every task kind of the application, whichever worker runs it. */
  registry: TRegistry
  adapter: OutboxAdapter<TTask, TTx, TExtraInput, TExtraFilters>
  options?: Partial<OutboxOptions>
  telemetry?: Partial<OutboxTelemetry<TTask>>
  hooks?: OutboxLifecycleHooks<
    AnyOutboxTaskFor<TRegistry, TaskExtraColumns<TTask>>,
    TTx,
    TSettledTxResult,
    TReclaimedTxResult
  >
  /** The switches that can hold kinds. Needed as soon as one kind of the registry names a switch. */
  switches?: OutboxSwitches<any, any>
  /** Left out, handler classes are built with `new` and no argument. */
  resolveHandler?: HandlerResolver
  /**
   * Builds the store of a runner made with `createDeliveryRunner({ definition })`. `TDelivery` types
   * the definitions it takes. The Drizzle and Lucid drivers of AdonisJS give it.
   */
  createDeliveryStore?: (definition: TDelivery) => DeliveryStore<TTx>
  /** What every runner made by `createDeliveryRunner` does, unless it is given its own. */
  delivery?: DeliveryDefaults<NoInfer<TDelivery>>
}

/** The defaults filled in, for the services themselves. */
export const resolveConfig = <TTask extends OutboxTask, TTx>(config: {
  registry: AnyTaskRegistry
  options?: Partial<OutboxOptions>
  telemetry?: Partial<OutboxTelemetry<TTask>>
  hooks?: OutboxLifecycleHooks<any, TTx, any, any>
  switches?: OutboxSwitches<any, any>
  resolveHandler?: HandlerResolver
}) => {
  const { registry, switches } = config
  const options = resolveOutboxOptions(config.options)

  assertRetryJitter(options)
  assertSwitchReadTimeout(options)
  assertSwitches(registry, switches)

  const telemetry = resolveTelemetry(config.telemetry)
  // The engine only knows rows. The registry's types are a promise its schemas keep.
  const hooks: OutboxLifecycleHooks<TTask, TTx, any, any> = config.hooks ?? {}

  return {
    options,
    telemetry,
    hooks,
    switches,
    handlers: new TaskHandlers({
      registry,
      options,
      telemetry,
      resolveHandler: config.resolveHandler ?? newHandler,
    }),
  }
}

/** Here and not in `resolveOutboxOptions`: the constants import nothing, so a browser can load them. */
const assertRetryJitter = ({ retryJitter }: Pick<OutboxOptions, 'retryJitter'>) => {
  // Written so that `NaN` is refused too.
  if (!(retryJitter >= 0 && retryJitter < 1)) {
    throw new OutboxError(`\`retryJitter\` must be at least 0 and below 1, not ${retryJitter}.`, {
      code: 'E_OUTBOX_OPTIONS',
    })
  }
}

/** The longest a timer waits. Past it, or at `Infinity`, it fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** Throws on a time that would make every read of the switches fail. */
export const assertSwitchReadTimeout = ({
  switchReadTimeoutMs,
}: Pick<OutboxOptions, 'switchReadTimeoutMs'>) => {
  // Written so that `NaN` is refused too.
  if (!(switchReadTimeoutMs > 0 && switchReadTimeoutMs <= MAX_TIMER_MS)) {
    throw new OutboxError(
      `\`switchReadTimeoutMs\` must be above 0 and at most ${MAX_TIMER_MS}, not ${switchReadTimeoutMs}.`,
      { code: 'E_OUTBOX_OPTIONS' },
    )
  }
}

/** Throws on a kind whose switch nobody could ever read or change. */
const assertSwitches = (
  registry: AnyTaskRegistry,
  switches: OutboxSwitches<any, any> | undefined,
) => {
  for (const [key, kinds] of kindsBySwitch(registry)) {
    if (!switches) {
      throw new OutboxError(
        `${kinds.join(', ')} can be held by the switch ${key}, but this outbox has no \`switches\`.`,
        { code: 'E_SWITCHES_NOT_CONFIGURED' },
      )
    }

    if (!Object.hasOwn(switches.definitions, key)) {
      throw new OutboxError(`No switch is defined as ${key}, which ${kinds.join(', ')} names.`, {
        code: 'E_SWITCH_UNKNOWN',
      })
    }
  }
}

/** Throws on options that would leave a worker idle, or let it lose every lease it takes. */
export const assertWorkerOptions = (
  options: Pick<OutboxOptions, 'concurrency' | 'fenceMarginMs' | 'heartbeatMs' | 'leaseMs'>,
) => {
  const { concurrency, fenceMarginMs, heartbeatMs, leaseMs } = options

  const refusal = [
    concurrency >= 1 ? null : `\`concurrency\` must be at least 1, not ${concurrency}.`,
    heartbeatMs > 0 && heartbeatMs < leaseMs
      ? null
      : `\`heartbeatMs\` (${heartbeatMs}) must be above 0 and shorter than \`leaseMs\` (${leaseMs}).`,
    fenceMarginMs < leaseMs
      ? null
      : `\`fenceMarginMs\` (${fenceMarginMs}) must be shorter than \`leaseMs\` (${leaseMs}).`,
  ].find((problem) => problem !== null)

  if (refusal) {
    throw new OutboxError(refusal, { code: 'E_OUTBOX_OPTIONS' })
  }
}

const clockProblem = (clock: TaskClock) => {
  const now = new Date()

  try {
    return nextClockRun(clock, now) > now ? null : 'it never moves forward'
  } catch (error) {
    // The time of day or the time zone cannot be read.
    return toError(error).message
  }
}

/**
 * What each clock said when it was found sound. The workers `with` makes share their clocks, and do
 * not check them again unless one was changed since.
 */
const soundClocks = new WeakMap<TaskClock, string>()

/** Throws on a clock that could not be armed: its task would never run. */
export const assertClocks = (registry: AnyTaskRegistry) => {
  for (const [kind, { clock }] of Object.entries(registry)) {
    if (!clock) {
      continue
    }

    const said = JSON.stringify(clock)

    if (soundClocks.get(clock) === said) {
      continue
    }

    const problem = clockProblem(clock)

    if (problem) {
      throw new OutboxError(`The clock of ${kind} is invalid: ${problem}`, {
        code: 'E_TASK_CLOCK_INVALID',
      })
    }

    soundClocks.set(clock, said)
  }
}

/** Runs a hook that comes after commit: nothing can be undone anymore, so an error is only logged. */
export const runAfterCommit = async (
  telemetry: Pick<OutboxTelemetry, 'log' | 'sanitizeError'>,
  input: { hook: string; fields: JsonRecord },
  run: () => void | Promise<void>,
) => {
  try {
    await run()
  } catch (error) {
    telemetry.log({
      level: 'error',
      message: `The ${input.hook} hook failed.`,
      error: telemetry.sanitizeError(error),
      fields: input.fields,
    })
  }
}
