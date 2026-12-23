import type { SwitchCatalog, SwitchKey } from './switches.js'
import type {
  AnySchema,
  PayloadSchema,
  TaskKindDefinition,
  TaskKindFields,
  TaskSwitchContract,
} from './types.js'

/** The switch exactly as a kind declares it. `never` and `unknown` stand for one left out. */
type DeclaredSwitch<TSwitch> = [TSwitch] extends [never]
  ? { switch?: undefined }
  : unknown extends TSwitch
    ? { switch?: undefined }
    : { switch: TSwitch }

/**
 * Declares one task kind. The handler's `task` and the result it may return are inferred from the
 * `payload` and `result` schemas written beside it.
 */
export const defineTask = <
  TPayload extends PayloadSchema | undefined = undefined,
  TResult extends AnySchema | undefined = undefined,
  TSwitch extends string | false = never,
  TTx = any,
  TExtra extends object = Record<never, never>,
>(
  // Read from a handler, TExtra would hide that it expects another payload.
  definition: TaskKindFields<TPayload, TResult, TTx, NoInfer<TExtra>> & DeclaredSwitch<TSwitch>,
  // Where any registry is expected, TSwitch would be read from it instead of from the definition.
): TaskKindFields<TPayload, TResult, TTx, TExtra> & DeclaredSwitch<NoInfer<TSwitch>> => definition

/** The schema a kind declares. A field left out is inferred as `unknown`, or not at all. */
type Declared<TSchemas, TName, TKind> = TName extends keyof TSchemas
  ? TSchemas[TName] extends TKind
    ? TSchemas[TName]
    : undefined
  : undefined

/** Refuses a field that is not a schema of this kind. */
type Checked<TSchema, TKind> = unknown extends TSchema
  ? unknown
  : TSchema extends TKind | undefined
    ? unknown
    : TKind

type DeclaredTasks<
  TKinds extends string,
  TPayloads,
  TResults,
  TSwitches,
  TTx,
  TExtra extends object,
> = {
  [K in TKinds]: TaskKindFields<
    Declared<TPayloads, K, PayloadSchema>,
    Declared<TResults, K, AnySchema>,
    TTx,
    TExtra
  > &
    DeclaredSwitch<TSwitches[K & keyof TSwitches]>
}

/** Takes the kinds, checks each against its own schemas, and keeps what each one declares. */
type DefineKinds<TSwitch extends string, TTx, TExtra extends object> = <
  TKinds extends string,
  TPayloads extends Record<string, unknown> = Record<never, never>,
  TResults extends Record<string, unknown> = Record<never, never>,
  TSwitches extends Record<string, unknown> = Record<never, never>,
>(
  registry: {
    // Apart from the payloads, which cannot be read from a kind that only has a handler.
    [K in TKinds]: Omit<TaskKindDefinition, 'payload' | 'result' | 'handler' | 'switch'> & {
      handler: TaskKindFields<
        Declared<TPayloads, K, PayloadSchema>,
        Declared<TResults, K, AnySchema>,
        TTx,
        TExtra
      >['handler']
    } & TaskSwitchContract<TSwitch>
  } & {
    [K in keyof TPayloads]: { payload?: TPayloads[K] & Checked<TPayloads[K], PayloadSchema> }
  } & {
    [K in keyof TResults]: { result?: TResults[K] & Checked<TResults[K], AnySchema> }
  } & {
    [K in keyof TSwitches]: { switch?: TSwitches[K] }
  },
) => DeclaredTasks<TKinds, TPayloads, TResults, TSwitches, TTx, TExtra>

/**
 * Declares every task kind of an application:
 *
 * ```ts
 * const tasks = defineTasks()({
 *   'mail.send': { payload: mailSchema, handler: () => import('./send_mail.js') },
 * })
 * ```
 *
 * Given the switches of the application, every kind names the one that can hold it, or `false`:
 *
 * ```ts
 * const tasks = defineTasks(switches)({
 *   'mail.send': { switch: 'mailer', payload: mailSchema, handler: () => import('./send_mail.js') },
 *   'tasks.purge': { switch: false, handler: () => import('./purge.js') },
 * })
 * ```
 *
 * `TTx` types the transaction `requeue` receives, and `TExtra` the application's own task columns.
 * TypeScript infers all type arguments or none, so with them the catalog is named too:
 * `defineTasks<typeof switches, Tx, Extra>(switches)`, or its keys:
 * `defineTasks<SwitchKey<typeof switches>, Tx, Extra>()`.
 */
export function defineTasks<
  TSwitch extends string = never,
  TTx = any,
  TExtra extends object = Record<never, never>,
>(): DefineKinds<TSwitch, TTx, TExtra>
export function defineTasks<
  TCatalog extends SwitchCatalog,
  TTx = any,
  TExtra extends object = Record<never, never>,
>(switches: TCatalog): DefineKinds<SwitchKey<TCatalog>, TTx, TExtra>
export function defineTasks(_switches?: SwitchCatalog): DefineKinds<any, any, any> {
  // SAFETY: the same object, seen through the schemas its parameter type just checked.
  return (registry) => registry as any
}
