import type { OutboxConfig } from './config.js'
import type { OutboxWorkerConfig } from './outbox_worker.js'
import type { AnyTaskRegistry, OutboxTask } from './types.js'

/**
 * What `outbox.with(...)` replaces. What is left out or `undefined` is inherited. `options` are
 * merged one by one, and any other value replaces the whole one it stands for.
 */
export type OutboxOverrides<
  TRegistry extends AnyTaskRegistry = AnyTaskRegistry,
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
  TDelivery = any,
> = Partial<
  Pick<OutboxConfig<TRegistry, TTask, TTx, TExtraInput, TExtraFilters>, 'adapter' | 'registry'>
> &
  Partial<
    Omit<
      OutboxConfig<
        // Only the registry and the adapter may say what the types are.
        NoInfer<TRegistry>,
        NoInfer<TTask>,
        NoInfer<TTx>,
        NoInfer<TExtraInput>,
        NoInfer<TExtraFilters>,
        any,
        any,
        TDelivery
      >,
      'adapter' | 'registry'
    >
  >

/** What `outboxWorker.with(...)` replaces, by the same rules. */
export type OutboxWorkerOverrides<
  TRegistry extends AnyTaskRegistry = AnyTaskRegistry,
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
> = OutboxOverrides<TRegistry, TTask, TTx, TExtraInput, TExtraFilters> &
  Pick<OutboxWorkerConfig, 'listenUrl' | 'workerId'> & {
    /** `null` makes a worker that only polls. */
    getListenUrl?: OutboxWorkerConfig['getListenUrl'] | null
  }

const given = <TValues extends object>(values: TValues): Partial<TValues> =>
  // SAFETY: the entries left are those of `values`.
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<TValues>

/** A configuration with its overrides applied. */
export const overrideConfig = <
  TConfig extends Pick<OutboxConfig, 'options'>,
  TOverrides extends Pick<OutboxConfig, 'options'>,
>(
  config: TConfig,
  overrides: TOverrides,
): TConfig => ({
  ...config,
  ...given(overrides),
  options: { ...config.options, ...given(overrides.options ?? {}) },
})
