import { AsyncLocalStorage } from 'node:async_hooks'
import { context, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import type {
  Attributes,
  Context,
  ContextManager,
  Span,
  SpanOptions,
  TracerProvider,
} from '@opentelemetry/api'

/** What a span received, as an exporter would see it. */
export interface RecordedSpan {
  id: string
  name: string
  kind: SpanKind
  parentId: string | null
  attributes: Attributes
  events: { name: string; attributes?: Attributes }[]
  status: SpanStatusCode
  message?: string
  exceptions: string[]
  ended: number
}

/** A tracer that keeps its spans, in the order they were started. */
export const createTracer = () => {
  const spans: RecordedSpan[] = []
  const tracers: string[] = []

  const startSpan = (name: string, options: SpanOptions = {}, parent = context.active()): Span => {
    const id = String(spans.length + 1).padStart(16, '0')

    const recorded: RecordedSpan = {
      id,
      name,
      kind: options.kind ?? SpanKind.INTERNAL,
      parentId: options.root ? null : (trace.getSpanContext(parent)?.spanId ?? null),
      attributes: { ...options.attributes },
      events: [],
      status: SpanStatusCode.UNSET,
      exceptions: [],
      ended: 0,
    }

    spans.push(recorded)

    const span = {
      spanContext: () => ({ spanId: id, traceId: '1'.repeat(32), traceFlags: 1 }),
      setAttribute: (key: string, value: any) => {
        recorded.attributes[key] = value
      },
      addEvent: (event: string, attributes?: Attributes) => {
        recorded.events.push({ name: event, attributes })
      },
      setStatus: ({ code, message }: { code: SpanStatusCode; message?: string }) => {
        Object.assign(recorded, { status: code, message })
      },
      recordException: (error: Error) => {
        recorded.exceptions.push(error.message)
      },
      end: () => {
        recorded.ended += 1
      },
    }

    return span as any
  }

  const provider: TracerProvider = {
    getTracer: (name, version) => {
      tracers.push(`${name}@${version}`)

      return { startSpan } as any
    },
  }

  return { provider, spans, startSpan, tracers }
}

/** The part of `AsyncLocalStorageContextManager` the instrumentation relies on. */
export class TestContextManager implements ContextManager {
  readonly #storage = new AsyncLocalStorage<Context>()

  active() {
    return this.#storage.getStore() ?? ROOT_CONTEXT
  }

  with(active: Context, fn: (...args: any[]) => any, thisArg?: any, ...args: any[]) {
    return this.#storage.run(active, () => fn.apply(thisArg, args))
  }

  attach(active: Context) {
    const previous = this.active()

    this.#storage.enterWith(active)

    return {
      dispose: () => {
        this.#storage.enterWith(previous)
      },
    }
  }

  bind<T>(_context: Context, target: T) {
    return target
  }

  enable() {
    return this
  }

  disable() {
    this.#storage.disable()

    return this
  }
}
