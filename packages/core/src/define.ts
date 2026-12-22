import type { AnySchema, PayloadSchema, TaskKindDefinition, TaskSwitchContract } from './types.js'

/**
 * Declares one task kind. The handler's `task` and the result it may return are inferred from the
 * `payload` and `result` schemas written beside it.
 */
export const defineTask = <
  TPayload extends PayloadSchema | undefined = undefined,
  TResult extends AnySchema | undefined = undefined,
  TSwitch extends string = never,
  TTx = any,
  TExtra extends object = Record<never, never>,
>(
  // Read from a handler, TExtra would hide that it expects another payload.
  definition: TaskKindDefinition<TPayload, TResult, TSwitch, TTx, NoInfer<TExtra>>,
): TaskKindDefinition<TPayload, TResult, TSwitch, TTx, TExtra> => definition

/** The schema a definition declares. A field left out is inferred as `unknown`. */
type Declared<TSchema, TKind> = TSchema extends TKind ? TSchema : undefined

/** Refuses a field that is not a schema of this kind. */
type Checked<TSchema, TKind> = unknown extends TSchema
  ? unknown
  : TSchema extends TKind | undefined
    ? unknown
    : TKind

type DeclaredTasks<TPayloads, TResults, TSwitch extends string, TTx, TExtra extends object> = {
  [K in keyof TPayloads]: TaskKindDefinition<
    Declared<TPayloads[K], PayloadSchema>,
    Declared<TResults[K & keyof TResults], AnySchema>,
    TSwitch,
    TTx,
    TExtra
  >
}

/**
 * Declares every task kind of an application:
 *
 * ```ts
 * const tasks = defineTasks<FeatureKey>()({
 *   'mail.send': { switch: 'mailer', payload: mailSchema, handler: () => import('./send_mail.js') },
 * })
 * ```
 *
 * `TSwitch` lists the switches that exist, `TTx` types the transaction `requeue` receives, and
 * `TExtra` the application's own task columns.
 */
export const defineTasks =
  <TSwitch extends string = string, TTx = any, TExtra extends object = Record<never, never>>() =>
  <TPayloads extends Record<string, unknown>, TResults extends Record<string, unknown>>(
    registry: {
      [K in keyof TPayloads]: Omit<
        TaskKindDefinition,
        'payload' | 'result' | 'handler' | 'switch' | 'internal'
      > & {
        payload?: TPayloads[K] & Checked<TPayloads[K], PayloadSchema>
        handler: TaskKindDefinition<
          Declared<TPayloads[K], PayloadSchema>,
          Declared<TResults[K & keyof TResults], AnySchema>,
          TSwitch,
          TTx,
          TExtra
        >['handler']
      } & TaskSwitchContract<TSwitch>
    } & {
      [K in keyof TResults]: { result?: TResults[K] & Checked<TResults[K], AnySchema> }
    },
  ) =>
    // SAFETY: the same object, seen through the schemas its parameter type just checked.
    registry as DeclaredTasks<TPayloads, TResults, TSwitch, TTx, TExtra>
