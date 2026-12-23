import type { TracingChannel } from 'node:diagnostics_channel'
import {
  deliveryRunChannel,
  settlementEvent,
  switchChangeChannel,
  taskEventOutcome,
  taskExecuteChannel,
  taskReclaimChannel,
  taskRecordChannel,
  taskSettleChannel,
  toError,
} from '@adonis-outbox/core'
import type {
  DeliveryRunMessage,
  OutboxTask,
  TaskExecuteMessage,
  TaskReclaimMessage,
  TaskRecordMessage,
  TaskSettleMessage,
} from '@adonis-outbox/core'
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import type {
  Attributes,
  AttributeValue,
  MeterProvider,
  Span,
  Tracer,
  TracerProvider,
} from '@opentelemetry/api'
import packageJson from '../package.json' with { type: 'json' }

/** What a tracing channel adds to a message whose operation threw. */
interface Failure {
  error?: unknown
}

/** The span of one kind of operation. */
interface Operation<TMessage> {
  open: (message: TMessage) => Span
  /** Completes the span before it ends, with what the operation wrote on its message. */
  close: (span: Span, message: TMessage) => void
}

/** Stops listening. */
type Unsubscribe = () => void

export interface InstrumentationState {
  enabled: boolean
}

const noop = () => {
  // Nothing to do.
}

const messagingAttributes = (
  operation: { name: string; type: 'process' | 'send' },
  kind: string | undefined,
): Attributes => ({
  'messaging.system': 'adonis_outbox',
  'messaging.operation.name': operation.name,
  'messaging.operation.type': operation.type,
  'messaging.destination.name': kind,
})

const taskAttributes = ({ task, workerId }: TaskExecuteMessage): Attributes => ({
  ...messagingAttributes({ name: 'execute', type: 'process' }, task.kind),
  'messaging.message.id': task.id,
  'task.id': task.id,
  'task.kind': task.kind,
  'task.key': task.key,
  'task.attempt': task.attempts + 1,
  'task.run': task.runs,
  'task.worker_id': workerId,
  'task.subject.type': task.subjectType ?? undefined,
  'task.subject.id': task.subjectId ?? undefined,
  'task.caused_by': task.causedBy ?? undefined,
  // The correlation id of the code that recorded the task.
  'task.trace_id': task.traceId ?? undefined,
})

const recordAttributes = ({ records, transactional }: TaskRecordMessage): Attributes => {
  const kinds = [...new Set(records.map((record) => record.kind))]

  return {
    ...messagingAttributes(
      { name: 'record', type: 'send' },
      kinds.length === 1 ? kinds[0] : undefined,
    ),
    'messaging.batch.message_count': records.length > 1 ? records.length : undefined,
    'task.kinds': kinds,
    'outbox.transactional': transactional,
  }
}

const isAttribute = (value: unknown): value is AttributeValue =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'

const failSpan = (span: Span, error: Error) => {
  span.recordException(error)
  span.setStatus({ code: SpanStatusCode.ERROR, message: error.message })
}

const closeTask = (span: Span, { outcome }: TaskExecuteMessage) => {
  if (!outcome) {
    return
  }

  span.setAttribute('task.outcome', outcome.type)

  if ('code' in outcome) {
    span.setAttribute('task.code', outcome.code)
  }

  if ('reason' in outcome) {
    span.setAttribute('task.wait_reason', outcome.reason)
  }

  if (taskEventOutcome(outcome) === 'failed' && 'code' in outcome) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: outcome.error ?? outcome.code })
  }
}

const closeDelivery = (span: Span, { run = {} }: DeliveryRunMessage) => {
  for (const [key, value] of Object.entries(run)) {
    if (isAttribute(value)) {
      span.setAttribute(`delivery.${key}`, value)
    }
  }
}

/**
 * Traces the outbox: `outbox.record`, `task <kind>`, `outbox.reclaim`, `delivery <name>` and
 * `outbox.switch.change`.
 *
 * ```ts
 * new NodeSDK({ instrumentations: [new OutboxInstrumentation()] })
 * ```
 *
 * It fits the `instrumentations` of the OpenTelemetry SDK, and `enable()` starts it by hand. What a
 * handler traces is nested in the span of its task with `@opentelemetry/api` 1.10 or later. Do not
 * use it together with a `runInSpan` of your own in the outbox telemetry: each task would have two
 * spans.
 */
export class OutboxInstrumentation {
  readonly instrumentationName: string = packageJson.name
  readonly instrumentationVersion: string = packageJson.version

  /** Called by the OpenTelemetry SDK. Gauges come from the `reportBacklog` telemetry hook instead. */
  readonly setMeterProvider: (provider: MeterProvider) => void = noop

  #provider: TracerProvider | null = null
  #subscriptions: Unsubscribe[] = []
  readonly #openSpans = new Set<Span>()
  /** A settlement publishes the same task object as the run it ends. */
  readonly #taskSpans = new WeakMap<OutboxTask, Span>()

  /** Starts tracing. Does nothing when it already does. */
  enable(): void {
    if (this.#subscriptions.length > 0) {
      return
    }

    this.#subscriptions = [
      this.#trace(taskRecordChannel, {
        open: (message) =>
          this.#tracer().startSpan('outbox.record', {
            kind: SpanKind.PRODUCER,
            attributes: recordAttributes(message),
          }),
        close: (span, { recorded = [] }) => {
          span.setAttribute('outbox.created', recorded.filter((task) => task.created).length)
        },
      }),
      this.#trace(taskExecuteChannel, {
        open: (message) => {
          const span = this.#tracer().startSpan(`task ${message.task.kind}`, {
            kind: SpanKind.CONSUMER,
            attributes: taskAttributes(message),
            // A worker outlives the code that started it, so each task is a trace of its own.
            root: true,
          })

          this.#taskSpans.set(message.task, span)

          return span
        },
        close: closeTask,
      }),
      this.#traceSettlements(),
      this.#traceReclaims(),
      this.#trace(deliveryRunChannel, {
        open: ({ id, name }) =>
          this.#tracer().startSpan(`delivery ${name}`, {
            attributes: { 'delivery.id': id, 'delivery.name': name },
          }),
        close: closeDelivery,
      }),
      this.#trace(switchChangeChannel, {
        open: ({ action, actorId, key }) =>
          this.#tracer().startSpan('outbox.switch.change', {
            attributes: {
              'switch.key': key,
              'switch.action': action,
              'switch.actor_id': actorId ?? undefined,
            },
          }),
        close: (span, { status }) => {
          // Unset when the store refused the change.
          if (status) {
            span.setAttribute('switch.state', status.state)
          }
        },
      }),
    ]
  }

  /** Stops tracing, and ends the spans still open. */
  disable(): void {
    for (const unsubscribe of this.#subscriptions) {
      unsubscribe()
    }

    for (const span of this.#openSpans) {
      span.end()
    }

    this.#subscriptions = []
    this.#openSpans.clear()
  }

  /** Called by the OpenTelemetry SDK. Without it, the global provider is used. */
  setTracerProvider(provider: TracerProvider): void {
    this.#provider = provider
  }

  /** Called by the OpenTelemetry SDK. */
  setConfig(config: Partial<InstrumentationState>): void {
    if (config.enabled === false) {
      this.disable()
    }
  }

  /** Read by the OpenTelemetry SDK, which then enables what is not. */
  getConfig(): InstrumentationState {
    return { enabled: this.#subscriptions.length > 0 }
  }

  /** Asked each time: the provider may be registered after this was enabled. */
  #tracer(): Tracer {
    return (this.#provider ?? trace).getTracer(
      this.instrumentationName,
      this.instrumentationVersion,
    )
  }

  /** Opens a span around each operation of a channel, and makes it the active one inside. */
  #trace<TMessage extends object>(
    channel: TracingChannel<TMessage, TMessage>,
    operation: Operation<TMessage>,
  ): Unsubscribe {
    const running = new WeakMap<TMessage, { span: Span; detach: () => void }>()

    const finish = (message: Failure & TMessage) => {
      const span = running.get(message)?.span

      // Already ended, by its error or by `disable()`.
      if (!span || !this.#openSpans.delete(span)) {
        return
      }

      operation.close(span, message)

      if (message.error !== undefined) {
        failSpan(span, toError(message.error))
      }

      span.end()
    }

    return listen(channel, {
      start: (message) => {
        const span = operation.open(message)
        // Not in the first versions of the API, where nested spans then keep their own parent.
        const token = context.attach?.(trace.setSpan(context.active(), span))

        this.#openSpans.add(span)
        running.set(message, { span, detach: () => token?.dispose() })
      },
      // The operation returned its promise: its caller gets its own context back.
      end: (message) => running.get(message)?.detach(),
      asyncEnd: finish,
      // An operation that throws before it returns a promise has no `asyncEnd`.
      error: finish,
    })
  }

  /** Says on the span of the task what its outcome led to. */
  #traceSettlements(): Unsubscribe {
    return listen<TaskSettleMessage>(taskSettleChannel, {
      asyncEnd: ({ task, outcome, next }) => {
        const span = this.#taskSpans.get(task)

        // Undefined when the settlement threw, which the span of the task reports.
        if (!span || next === undefined) {
          return
        }

        if (next === null) {
          span.addEvent('lease.lost', { 'lease.detected_by': 'settle' })

          return
        }

        const event = settlementEvent({ outcome, next })

        if (event) {
          span.addEvent(event.name, event.attributes)
        }
      },
    })
  }

  /** A worker looks for lost tasks all the time: only a pass that found some, or failed, is traced. */
  #traceReclaims(): Unsubscribe {
    const startedAt = new WeakMap<TaskReclaimMessage, number>()

    return listen<TaskReclaimMessage>(taskReclaimChannel, {
      start: (message) => {
        startedAt.set(message, Date.now())
      },
      asyncEnd: (message) => {
        const { error, expired = [], workerId } = message

        if (expired.length === 0 && error === undefined) {
          return
        }

        const span = this.#tracer().startSpan('outbox.reclaim', {
          attributes: {
            'task.worker_id': workerId,
            'task.kinds': [...new Set(expired.map((task) => task.kind))],
            'outbox.reclaimed': expired.length,
          },
          root: true,
          startTime: startedAt.get(message),
        })

        for (const task of expired) {
          span.addEvent('lease.lost', {
            'lease.detected_by': 'reclaim',
            'task.id': task.id,
            'task.kind': task.kind,
            'task.worker_id': task.workerId ?? undefined,
          })
        }

        if (error !== undefined) {
          failSpan(span, toError(error))
        }

        span.end()
      },
    })
  }
}

const listen = <TMessage extends object>(
  channel: TracingChannel<TMessage, TMessage>,
  handlers: Partial<
    Record<'asyncEnd' | 'end' | 'error' | 'start', (message: TMessage & Failure) => void>
  >,
): Unsubscribe => {
  const subscribers = {
    asyncStart: noop,
    asyncEnd: noop,
    end: noop,
    error: noop,
    start: noop,
    ...handlers,
  }

  channel.subscribe(subscribers)

  return () => {
    channel.unsubscribe(subscribers)
  }
}
