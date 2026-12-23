import type { OutboxOptions } from './constants.js'
import { payloadMarkerKeys, readPayload } from './schema.js'
import type { OutboxTelemetry } from './telemetry.js'
import type {
  AnyTaskKindDefinition,
  AnyTaskRegistry,
  HandlerResolver,
  OutboxTask,
  TaskHandler,
  TaskHandlerConstructor,
  TaskHandlerFunction,
  TaskHandlerInput,
  TaskHandlerLoader,
  TaskOutcome,
  TaskRunContext,
} from './types.js'

export const newHandler: HandlerResolver = (constructor) => new constructor()

/** Every way to declare a handler but a ready-made object. */
type TaskHandlerCallable = TaskHandlerLoader | TaskHandlerConstructor | TaskHandlerFunction<any>

/** What the functions already called turned out to be, so each is only told apart once. */
const knownFunctions = new WeakMap<TaskHandlerCallable, 'handler' | 'loader'>()

const isCallable = (handler: TaskHandlerInput): handler is TaskHandlerCallable =>
  typeof handler === 'function'

const isConstructor = (handler: TaskHandlerCallable): handler is TaskHandlerConstructor =>
  // The prototype of a class is read-only. The one of a plain function is not, and an arrow or
  // async function has none.
  Object.getOwnPropertyDescriptor(handler, 'prototype')?.writable === false ||
  typeof handler.prototype?.run === 'function'

const isHandlerModule = (value: unknown): value is { default: TaskHandlerConstructor } =>
  typeof value === 'object' &&
  value !== null &&
  'default' in value &&
  typeof value.default === 'function'

/** In the global registry, so a mark holds across two copies of this package. */
const LAZY_HANDLER = Symbol.for('adonis-outbox.lazy-handler')

/**
 * Says that a function loads a handler, so the engine never has to read its source to know. A build
 * that drops function sources (`bun build --aot --no-compile-function-source`) leaves nothing to read.
 */
export const markLazyHandler = <TLoader extends TaskHandlerLoader>(loader: TLoader): TLoader =>
  Object.defineProperty(loader, LAZY_HANDLER, { value: true })

export const isLazyHandler = (handler: TaskHandlerCallable): boolean => LAZY_HANDLER in handler

/** Spaces and comments, which bundlers add around what they rewrite. */
const GAP = String.raw`(?:\s|/\*(?:[^*]|\*(?!/))*\*/|//[^\n]*\n)*`

const NAME = String.raw`[\w$]+`

/** The start of an arrow or of a function without parameters. */
const ARROW = String.raw`\(${GAP}\)${GAP}=>`
const FUNCTION = String.raw`(?:function\b${GAP})?(?:${NAME}${GAP})?\(${GAP}\)${GAP}(?=\{)`

const RETURN = String.raw`${GAP}(?:\{${GAP}return\b${GAP})?`

/** Everything of a loader up to what it returns. */
const LOADER = String.raw`^${GAP}(?:async\b${GAP})?(?:${ARROW}|${FUNCTION})${RETURN}`

const OPEN = String.raw`(?:\(|await\b)${GAP}`

/** What closes a function that does nothing else. */
const END = String.raw`(?:${GAP}[;)}])*${GAP}$`

/** `import(`, or what Vite turns it into, in the tests of an application for example. */
const IMPORT = String.raw`(?:import|__vite_ssr_dynamic_import__)${GAP}\(`

const REQUIRE = String.raw`require(?:_${NAME})?\([^()]*\)`

/** What a build puts in the place of a module. */
const BUILT_MODULE = [
  // `exports_mail`
  String.raw`${NAME}(?=${GAP}[;)}])`,
  // `(init_mail(), exports_mail)`, for a module that runs on first use
  String.raw`\(${GAP}init_${NAME}\(\)${GAP},${GAP}${NAME}${GAP}\)`,
  // `require('./mail')`, `__toESM(require_mail())` or `__importStar(require('./mail'))`
  String.raw`(?:(?:__toESM|__importStar|_interop_?[rR]equire_?[wW]ildcard)\(${GAP})?${REQUIRE}`,
].join('|')

/** The sources that load a module and do nothing else. */
const LOADER_SOURCES = [
  // `() => import('./mail.js')`
  new RegExp(`${LOADER}${IMPORT}`, 'u'),
  // `async () => await import('./mail.js')`. Nothing may follow, or it could use what it loads.
  new RegExp(String.raw`${LOADER}(?:${OPEN})+${IMPORT}[^()]*\)${END}`, 'u'),
  // `() => Promise.resolve().then(() => exports_mail)`, as builds write it
  new RegExp(
    String.raw`${LOADER}(?:${OPEN})*Promise${GAP}\.resolve\(\)${GAP}\.then\(${GAP}(?:${ARROW}|${FUNCTION})${RETURN}(?:${BUILT_MODULE})${END}`,
    'u',
  ),
]

/**
 * Whether a function loads a module, as opposed to being the handler itself. Only asked before the
 * function ever ran, because calling it to find out would do the work.
 *
 * A marked function is a loader. Any other is one only when its source loads a module and does
 * nothing else, so a handler never runs by mistake. A build that drops or renames what these
 * patterns read needs `markLazyHandler`.
 */
const readsAsLoader = (handler: TaskHandlerCallable) => {
  if (isLazyHandler(handler)) {
    return true
  }

  const source = Function.prototype.toString.call(handler)

  return LOADER_SOURCES.some((loads) => loads.test(source))
}

/** Runs the handlers of a registry, whichever way each one was declared. */
export class TaskHandlers {
  private readonly markerKeys: readonly string[]

  constructor(
    private readonly input: {
      registry: AnyTaskRegistry
      resolveHandler: HandlerResolver
      options: OutboxOptions
      telemetry: Pick<OutboxTelemetry, 'log' | 'sanitizeError'>
    },
  ) {
    this.markerKeys = payloadMarkerKeys(input.options.stickyPayloadKeys)
  }

  /** Throws `OutboxValidationError` when the stored payload does not match its schema. */
  async typed<TTask extends OutboxTask>(
    task: TTask,
    definition: AnyTaskKindDefinition | undefined = this.input.registry[task.kind],
  ): Promise<TTask> {
    if (!definition?.payload) {
      return task
    }

    const payload = await readPayload({
      kind: task.kind,
      schema: definition.payload,
      payload: task.payload,
      markerKeys: this.markerKeys,
    })

    return { ...task, payload }
  }

  /** The task as its schema reads it, or as stored when the schema refuses it. */
  async typedOrStored<TTask extends OutboxTask>(task: TTask): Promise<TTask> {
    try {
      return await this.typed(task)
    } catch {
      return task
    }
  }

  async run(
    definition: AnyTaskKindDefinition,
    task: OutboxTask,
    context: TaskRunContext,
  ): Promise<TaskOutcome<any>> {
    const input: TaskHandlerInput = definition.handler

    if (!isCallable(input)) {
      return await input.run(task, context)
    }

    if (isConstructor(input)) {
      const handler = await this.input.resolveHandler(input)

      return await handler.run(task, context)
    }

    const answer = await input(task, context)

    if (isHandlerModule(answer)) {
      knownFunctions.set(input, 'loader')

      const handler = await this.input.resolveHandler(answer.default)

      return await handler.run(task, context)
    }

    knownFunctions.set(input, 'handler')

    return answer
  }

  /** Runs the kind's `requeue`, if it has one, in the transaction of the requeue. */
  async requeue<TTx>(task: OutboxTask, tx: TTx) {
    const handler = await this.lifecycle(task.kind)

    if (handler?.requeue) {
      await handler.requeue(await this.typedOrStored(task), tx)
    }
  }

  /** Runs the kind's `abandon`, if it has one. The task has already ended, so an error is only logged. */
  async abandon(task: OutboxTask) {
    try {
      const handler = await this.lifecycle(task.kind)

      if (handler?.abandon) {
        await handler.abandon(await this.typedOrStored(task))
      }
    } catch (error) {
      this.input.telemetry.log({
        level: 'error',
        message: `The abandon handler of ${task.kind} failed.`,
        error: this.input.telemetry.sanitizeError(error),
        fields: { task: { id: task.id, kind: task.kind, abandon: 'failed' } },
      })
    }
  }

  /** The handler object that may carry `abandon` and `requeue`. A bare function carries neither. */
  private async lifecycle(kind: string): Promise<TaskHandler<any, any, any> | null> {
    const input: TaskHandlerInput | undefined = this.input.registry[kind]?.handler

    if (!input) {
      return null
    }

    if (!isCallable(input)) {
      return input
    }

    if (isConstructor(input)) {
      return await this.input.resolveHandler(input)
    }

    const known = knownFunctions.get(input) ?? (readsAsLoader(input) ? 'loader' : 'handler')

    if (known === 'handler' || (input.length > 0 && !isLazyHandler(input))) {
      return null
    }

    // SAFETY: it is known to load a module, without a parameter. What it loads is checked below.
    const loaded = await (input as TaskHandlerLoader)()

    return isHandlerModule(loaded) ? await this.input.resolveHandler(loaded.default) : null
  }
}
