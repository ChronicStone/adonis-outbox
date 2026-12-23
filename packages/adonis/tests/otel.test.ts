import {
  createMemoryAdapter,
  createMemorySwitchStore,
  defineTasks,
  deliveryRunChannel,
  OutboxService,
  OutboxSwitches,
  OutboxWorker,
  taskAgain,
  taskDone,
  taskFail,
  taskRetry,
  taskWait,
} from '@adonis-outbox/core'
import type { AnyTaskRegistry, TaskHandlerFunction } from '@adonis-outbox/core'
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import packageJson from '../package.json' with { type: 'json' }
import { OutboxInstrumentation } from '../src/otel.js'
import { createTracer, TestContextManager } from './otel_support.js'

const base = { kind: 'job', key: 'a', createdBy: 'test' }

const setup = (run: TaskHandlerFunction<any>) => {
  const tasks: AnyTaskRegistry = defineTasks()({ job: { handler: run } })
  const adapter = createMemoryAdapter()

  const config = {
    registry: tasks,
    adapter,
    telemetry: { log: vi.fn<() => void>(), getCorrelationId: () => 'request-1' },
  }

  const tracer = createTracer()
  const instrumentation = new OutboxInstrumentation()

  instrumentation.setTracerProvider(tracer.provider)
  instrumentation.enable()
  context.setGlobalContextManager(new TestContextManager())
  onTestFinished(() => {
    instrumentation.disable()
    context.disable()
  })

  return {
    ...tracer,
    adapter,
    instrumentation,
    outbox: new OutboxService(config),
    worker: new OutboxWorker(config),
    rival: new OutboxWorker(config),
  }
}

describe('spans', () => {
  test('outbox.record says what was recorded', async () => {
    const { outbox, spans, tracers } = setup(async () => taskDone())

    await outbox.record(base)
    await outbox.recordMany([base, { ...base, key: 'b' }])

    expect(spans).toMatchObject([
      {
        name: 'outbox.record',
        kind: SpanKind.PRODUCER,
        attributes: {
          'messaging.system': 'adonis_outbox',
          'messaging.operation.type': 'send',
          'messaging.destination.name': 'job',
          'outbox.transactional': false,
          'outbox.created': 1,
        },
        ended: 1,
      },
      { attributes: { 'messaging.batch.message_count': 2, 'outbox.created': 1 }, ended: 1 },
    ])
    expect(new Set(tracers)).toStrictEqual(new Set([`adonis-outbox@${packageJson.version}`]))
  })

  test('task <kind> is a trace of its own, and what the handler traces is nested in it', async () => {
    let inside: string | undefined

    const { outbox, spans, startSpan, worker } = setup(async () => {
      await Promise.resolve()
      inside = trace.getActiveSpan()?.spanContext().spanId
      startSpan('query').end()

      return taskDone()
    })

    const { id } = await outbox.record({
      ...base,
      subject: { type: 'user', id: '7' },
      causedBy: 'signup',
    })

    const caller = startSpan('caller')

    await context.with(trace.setSpan(context.active(), caller), async () => {
      const processed = worker.processDue()

      // The span of a task never stays active in the code that started the worker.
      expect(trace.getActiveSpan()).toBe(caller)

      await processed
    })

    const task = spans.find((span) => span.name === 'task job')

    expect(task).toMatchObject({
      kind: SpanKind.CONSUMER,
      parentId: null,
      attributes: {
        'messaging.message.id': id,
        'task.id': id,
        'task.kind': 'job',
        'task.key': 'a',
        'task.attempt': 1,
        'task.subject.type': 'user',
        'task.subject.id': '7',
        'task.caused_by': 'signup',
        'task.trace_id': 'request-1',
        'task.outcome': 'DONE',
      },
      status: SpanStatusCode.UNSET,
      ended: 1,
    })
    expect(inside).toBe(task?.id)
    expect(spans.find((span) => span.name === 'query')?.parentId).toBe(task?.id)
    expect(trace.getActiveSpan()).toBeUndefined()
  })

  test('concurrent tasks keep their own active span', async () => {
    const seen = new Map<string, string | undefined>()

    const { outbox, spans, worker } = setup(async (task: { id: string }) => {
      await new Promise((resolve) => {
        setTimeout(resolve, 5)
      })
      seen.set(task.id, trace.getActiveSpan()?.spanContext().spanId)

      return taskDone()
    })

    await outbox.recordMany([base, { ...base, key: 'b' }, { ...base, key: 'c' }])
    await worker.processDue()

    const expected = spans
      .filter((span) => span.name === 'task job')
      .map((span) => [span.attributes['task.id'], span.id])

    expect(new Set(seen.values()).size).toBe(3)
    expect(new Map(expected as [string, string][])).toStrictEqual(seen)
  })

  test('a failure sets the status of the span', async () => {
    const { outbox, spans, worker } = setup(async () =>
      taskFail({ code: 'NO_ACCOUNT', error: 'No such account.' }),
    )

    await outbox.record(base)
    await worker.processDue()

    expect(spans.at(-1)).toMatchObject({
      attributes: { 'task.outcome': 'FAIL', 'task.code': 'NO_ACCOUNT' },
      status: SpanStatusCode.ERROR,
      message: 'No such account.',
      ended: 1,
    })
  })

  test('a record that throws fails its span', async () => {
    const { adapter, outbox, spans } = setup(async () => taskDone())

    vi.spyOn(adapter, 'transaction').mockRejectedValue(new Error('no database'))
    vi.spyOn(adapter, 'insertTasks').mockRejectedValue(new Error('no database'))

    await expect(outbox.record(base)).rejects.toThrow('no database')

    expect(spans.at(-1)).toMatchObject({
      name: 'outbox.record',
      status: SpanStatusCode.ERROR,
      exceptions: ['no database'],
      ended: 1,
    })
  })

  test('an operation that throws before it returns a promise ends its span', async () => {
    const { instrumentation, spans } = setup(async () => taskDone())

    expect(() =>
      deliveryRunChannel.tracePromise(
        () => {
          throw new Error('no plan')
        },
        { id: 'run-1', name: 'news.send' },
      ),
    ).toThrow('no plan')
    expect(trace.getActiveSpan()).toBeUndefined()

    // Nothing is left open for it to end a second time.
    instrumentation.disable()

    expect(spans).toMatchObject([
      { status: SpanStatusCode.ERROR, message: 'no plan', exceptions: ['no plan'], ended: 1 },
    ])
  })

  test('delivery <kind> carries the counters of the run', async () => {
    const { spans } = setup(async () => taskDone())

    await deliveryRunChannel.tracePromise(
      async () => {
        await Promise.resolve()
      },
      { id: 'run-1', name: 'news.send', run: { sent: 3, partial: false, detail: { a: 1 } } },
    )

    expect(spans).toMatchObject([
      {
        name: 'delivery news.send',
        attributes: { 'delivery.id': 'run-1', 'delivery.sent': 3, 'delivery.partial': false },
        ended: 1,
      },
    ])
    expect(spans[0]?.attributes).not.toHaveProperty('delivery.detail')
  })
})

describe('outbox.switch.change', () => {
  const change = { reason: 'the bank of Ada is down', actorId: 'ada' }

  test('says which switch, by whom, and what it became', async () => {
    const { spans } = setup(async () => taskDone())

    const switches = new OutboxSwitches({
      definitions: { mailer: { default: 'disabled' } },
      store: createMemorySwitchStore(),
    })

    await switches.enable('mailer', change)
    await switches.reset('mailer', { reason: 'over' })

    expect(spans).toMatchObject([
      {
        name: 'outbox.switch.change',
        attributes: {
          'switch.key': 'mailer',
          'switch.action': 'enable',
          'switch.actor_id': 'ada',
          'switch.state': 'enabled',
        },
        status: SpanStatusCode.UNSET,
        ended: 1,
      },
      {
        attributes: {
          'switch.action': 'reset',
          'switch.actor_id': undefined,
          'switch.state': 'disabled',
        },
        ended: 1,
      },
    ])
    // A reason is free text, which may name a customer.
    expect(JSON.stringify(spans)).not.toContain(change.reason)
  })

  test('fails with the store, and has no state', async () => {
    const { spans } = setup(async () => taskDone())
    const store = createMemorySwitchStore()
    const switches = new OutboxSwitches({ definitions: { mailer: {} }, store })

    vi.spyOn(store, 'write').mockRejectedValue(new Error('no database'))

    await expect(switches.disable('mailer', change)).rejects.toThrow('no database')

    expect(spans).toMatchObject([
      { status: SpanStatusCode.ERROR, exceptions: ['no database'], ended: 1 },
    ])
    expect(spans[0]?.attributes).not.toHaveProperty('switch.state')
  })
})

describe('events', () => {
  test('retry.scheduled and wait are on the span of the task', async () => {
    const outcomes = [
      taskRetry({ code: 'TIMEOUT', error: 'Too slow.' }),
      taskWait({ reason: 'provider', until: new Date(Date.now() + 60_000) }),
      taskAgain({ at: new Date(Date.now() + 60_000) }),
    ]

    const { adapter, outbox, spans, worker } = setup(async () => outcomes.shift() ?? taskDone())

    await outbox.recordMany([base, { ...base, key: 'b' }, { ...base, key: 'c' }])
    await worker.processDue()

    const events = spans.flatMap((span) => span.events.map((event) => event.name))

    expect(events).toContain('retry.scheduled')
    expect(events).toContain('wait')
    expect(adapter.tasks()).toHaveLength(3)
  })

  test('lease.lost is said by the settlement that found out', async () => {
    const { outbox, rival, spans, worker } = setup(async () => {
      // Another worker believes this one is dead, and takes its task back.
      await rival.reclaimExpired({ now: new Date(Date.now() + 86_400_000) })

      return taskDone()
    })

    await outbox.record(base)
    await worker.processDue()

    const task = spans.find((span) => span.name === 'task job')

    expect(task?.events).toStrictEqual([
      { name: 'lease.lost', attributes: { 'lease.detected_by': 'settle' } },
    ])
  })

  test('outbox.reclaim names each lost task, and an empty pass is not traced', async () => {
    const { adapter, outbox, spans, worker } = setup(async () => taskDone())
    const { id } = await outbox.record(base)

    await worker.reclaimExpired()

    expect(spans.map((span) => span.name)).toStrictEqual(['outbox.record'])

    await adapter.claimTask({
      kinds: ['job'],
      claimToken: 'token',
      leaseUntil: new Date(Date.now() - 1),
      workerId: 'dead',
      now: new Date(),
    })
    await worker.reclaimExpired()

    expect(spans.at(-1)).toMatchObject({
      name: 'outbox.reclaim',
      parentId: null,
      attributes: { 'outbox.reclaimed': 1, 'task.kinds': ['job'] },
      events: [
        {
          name: 'lease.lost',
          attributes: { 'lease.detected_by': 'reclaim', 'task.id': id, 'task.worker_id': 'dead' },
        },
      ],
      ended: 1,
    })
  })
})

describe('lifecycle', () => {
  test('enable is idempotent, and disable stops and ends what is open', async () => {
    const { promise, resolve } = Promise.withResolvers<null>()

    const { instrumentation, outbox, spans, worker } = setup(async () => {
      await promise

      return taskDone()
    })

    instrumentation.enable()
    await outbox.record(base)

    expect(spans).toHaveLength(1)

    const processed = worker.processDue()

    await expect.poll(() => spans.length).toBe(2)
    expect(instrumentation.getConfig()).toStrictEqual({ enabled: true })

    instrumentation.setConfig({ enabled: false })
    resolve(null)
    await processed
    await outbox.record({ ...base, key: 'b' })

    expect(instrumentation.getConfig()).toStrictEqual({ enabled: false })
    expect(spans.map((span) => span.ended)).toStrictEqual([1, 1])
  })

  test('uses the global provider by default, even one registered later', async () => {
    const { instrumentation, outbox } = setup(async () => taskDone())
    const { provider, spans } = createTracer()

    instrumentation.disable()

    const other = new OutboxInstrumentation()

    other.enable()
    trace.setGlobalTracerProvider(provider)
    onTestFinished(() => {
      other.disable()
      trace.disable()
    })
    await outbox.record(base)

    expect(spans.map((span) => span.name)).toStrictEqual(['outbox.record'])
  })
})
