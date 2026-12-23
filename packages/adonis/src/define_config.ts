import type {
  AnyOutboxTaskFor,
  AnyTaskRegistry,
  DeliveryDefaults,
  OutboxLifecycleHooks,
  OutboxOptions,
  OutboxTask,
  OutboxTelemetry,
  SwitchDefinition,
  TaskExtraColumns,
  TaskKind,
  TaskSwitch,
} from '@adonis-outbox/core'
import type {
  FromApp,
  NoDeliveryDefinition,
  OutboxConfig,
  OutboxDriverProvider,
  OutboxLane,
  OutboxSwitchProvider,
} from './types.js'

/**
 * What the switches of the tasks require: nothing without any, else a catalog that defines them all.
 * It may define more. A registry whose kinds are not known is only checked when it runs.
 */
type SwitchesOf<TSwitch extends string> = [TSwitch] extends [never]
  ? unknown
  : string extends TSwitch
    ? unknown
    : { switches: { readonly definitions: Readonly<Record<TSwitch, SwitchDefinition>> } }

/**
 * Defines the outbox of an application, in `config/outbox.ts`. The tasks and the driver give every
 * type: the kinds, their payloads, the transaction handle and the application's own columns.
 *
 * `switches` is required as soon as a task names a switch, and must define every one they name.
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
  TSwitchKey extends string = never,
  TWritable extends boolean = false,
>(
  config: {
    driver: OutboxDriverProvider<TTask, TTx, TExtraInput, TExtraFilters, TDelivery>
    tasks: TRegistry
    switches?: OutboxSwitchProvider<TSwitchKey, TWritable>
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
  } & SwitchesOf<TaskSwitch<NoInfer<TRegistry>>>,
): OutboxConfig<
  TRegistry,
  TTask,
  TTx,
  TExtraInput,
  TExtraFilters,
  any,
  any,
  TDelivery,
  TSwitchKey,
  TWritable
> => config
