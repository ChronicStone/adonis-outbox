import type {
  AnyOutboxTaskFor,
  AnyTaskRegistry,
  DeliveryDefaults,
  OutboxLifecycleHooks,
  OutboxOptions,
  OutboxTask,
  OutboxTelemetry,
  SwitchProvider,
  TaskExtraColumns,
  TaskKind,
} from '@adonis-outbox/core'
import type {
  FromApp,
  NoDeliveryDefinition,
  OutboxConfig,
  OutboxDriverProvider,
  OutboxLane,
} from './types.js'

/**
 * Defines the outbox of an application, in `config/outbox.ts`. The tasks and the driver give every
 * type: the kinds, their payloads, the transaction handle and the application's own columns.
 */
export const defineConfig = <
  TRegistry extends AnyTaskRegistry,
  TTask extends OutboxTask,
  TTx,
  TExtraInput extends object,
  TExtraFilters extends object,
  TSettledTxResult = undefined,
  TReclaimedTxResult = undefined,
  TDelivery = NoDeliveryDefinition,
>(config: {
  driver: OutboxDriverProvider<TTask, TTx, TExtraInput, TExtraFilters, TDelivery>
  tasks: TRegistry
  switches?: FromApp<SwitchProvider>
  hooks?: FromApp<
    OutboxLifecycleHooks<
      AnyOutboxTaskFor<NoInfer<TRegistry>, TaskExtraColumns<NoInfer<TTask>>>,
      NoInfer<TTx>,
      TSettledTxResult,
      TReclaimedTxResult
    >
  >
  telemetry?: FromApp<Partial<OutboxTelemetry<NoInfer<TTask>>>>
  options?: Partial<OutboxOptions>
  delivery?: FromApp<DeliveryDefaults<NoInfer<TDelivery>>>
  lanes?: Record<string, OutboxLane<TaskKind<NoInfer<TRegistry>>>>
}): OutboxConfig<TRegistry, TTask, TTx, TExtraInput, TExtraFilters, any, any, TDelivery> => config
