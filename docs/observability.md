# Observability

The outbox reports what it does in four ways. Each one works alone.

| Use                       | For                                                                            |
| ------------------------- | ------------------------------------------------------------------------------ |
| `node ace outbox:status`  | A look at the queue and the switches from a terminal, or as JSON with `--json` |
| `adonis-outbox/otel`      | OpenTelemetry spans, without writing any code                                  |
| AdonisJS events and hooks | Reacting to failures in your app: alerts, notices, follow-up tasks             |
| `telemetry`               | Wide events, logs, gauges, correlation ids, and redaction                      |

`outbox:status` counts what is due, running, waiting, held and failed for each kind, then lists every switch with its state, what it holds, until when and why. `node ace outbox:switches` shows the switches alone, with their defaults, their kinds and where they are kept, and ends with the exit code 1 when one cannot be read. With `--json`, neither prints payloads, nor why and by whom a switch was changed.

## OpenTelemetry

Add `OutboxInstrumentation` to your SDK, in the file that runs before the rest of the app:

```ts
// otel.ts
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { NodeSDK } from '@opentelemetry/sdk-node'
import { OutboxInstrumentation } from 'adonis-outbox/otel'

const sdk = new NodeSDK({
  serviceName: 'billing',
  traceExporter: new OTLPTraceExporter(),
  instrumentations: [new OutboxInstrumentation()],
})

sdk.start()
```

| Span                   | Covers                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| `outbox.record`        | Recording one task or a batch. A child of the active span.                                        |
| `task <kind>`          | One attempt, with its outcome. The root of its own trace.                                         |
| `outbox.reclaim`       | A pass that took back lost tasks, or failed. Others are quiet.                                    |
| `delivery <name>`      | One run of a [DeliveryRunner](./delivery-runner.md).                                              |
| `outbox.switch.change` | An operator enabled, disabled or reset a [switch](./getting-started.md#hold-tasks-with-switches). |

A task span carries `task.id`, `task.kind`, `task.key`, `task.attempt`, `task.outcome` and `task.code`, and the events `retry.scheduled`, `wait` and `lease.lost`. A switch span carries `switch.key`, `switch.action`, `switch.actor_id` and `switch.state`. Payloads, results and the reason of a switch are never on a span.

What a handler traces is nested under its task span with `@opentelemetry/api` 1.10 or later. Do not combine the instrumentation with a `telemetry.runInSpan` of your own, or each task gets two spans.

## Events

The provider emits these on the AdonisJS emitter:

| Event                   | When                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `outbox:recorded`       | Tasks were recorded. With `transactional: true`, your transaction has not committed yet.   |
| `outbox:settled`        | An attempt was settled, also when the task runs again. See `next.state`.                   |
| `outbox:reclaimed`      | Tasks of a dead worker were taken back.                                                    |
| `outbox:exhausted`      | A task ended as `FAILED`.                                                                  |
| `outbox:cancelled`      | An operator cancelled or ignored a task.                                                   |
| `outbox:switch:changed` | An operator enabled, disabled or reset a switch. Has its `key`, `action` and new `status`. |

```ts
import emitter from '@adonisjs/core/services/emitter'
import logger from '@adonisjs/core/services/logger'
import type {} from 'adonis-outbox'

emitter.on('outbox:exhausted', ({ outcome, task }) => {
  logger.error(
    { taskId: task.id, kind: task.kind, outcome: outcome.type },
    'A task failed for good',
  )
})
```

They are emitted in the process that did the work, so most of them fire in the worker. `outbox:switch:changed` fires where the change was made, once it is stored: the web server, or the Ace command. A switch that turns back by itself at its `until` emits nothing.

## Hooks

Use a hook instead of an event when the reaction must commit with the task. `onSettledInTx` runs in the settling transaction: if it throws, the settlement rolls back and the task runs again once its lease ends. What it returns reaches `onSettled`, after commit, as `txResult`.

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { alerts } from '#database/alerts'
import { outboxSchema } from '#database/outbox_schema'
import { publishAlert } from '#services/alerts'
import { db } from '#services/db'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.drizzle({ db, schema: outboxSchema }),
  tasks,
  hooks: {
    onSettledInTx: async (tx, { next, task }) => {
      if (next.state !== 'FAILED') {
        return null
      }

      const [alert] = await tx
        .insert(alerts)
        .values({ taskId: task.id, code: next.code ?? null })
        .returning()

      return alert ?? null
    },
    onSettled: async ({ txResult }) => {
      if (txResult) {
        await publishAlert(txResult.id)
      }
    },
  },
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

There are also `onReclaimedInTx` and `onReclaimed`, for the tasks of a dead worker, then `onExhausted`, `onCancelled` and `onSwitchChanged`. A task that fails because its worker died goes through the reclaim hooks, not the settle ones. The hooks after commit cannot undo anything, so an error there is only logged.

`hooks`, `telemetry` and `delivery` also take a function of the application, `async (app) => ({ ... })`, to get services from the container.

## Telemetry

`telemetry` takes any part of `OutboxTelemetry`:

| Method                                             | What it is for                                                                                  |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `runWithEvent`                                     | One wide event for each run, reclaim, and outage of the polling, of `LISTEN` or of the switches |
| `log`                                              | What no event tells: a hook that failed, a message that could not be sent                       |
| `getCorrelationId`                                 | Stored as `traceId` on the tasks and attempts written now                                       |
| `getActiveCause`                                   | Stored as `causedBy` on a recorded task, such as `user:12` or `task:<id>`                       |
| `reportBacklog`                                    | A sample of the queue every 30 seconds, per kind                                                |
| `sanitizeError`                                    | Turns what was thrown into an error that is safe to store and log                               |
| `redactOutcome`                                    | Removes what must not be stored from an outcome, before it is settled or traced                 |
| `runInSpan`, `tagSpan`, `failSpan`, `addSpanEvent` | Your own spans, instead of `OutboxInstrumentation`                                              |

Without `telemetry`, the engine's own warnings go to the AdonisJS logger. Once you give one, include `log`, or they are dropped.

An error is told once. With a `runWithEvent` of yours, the error of a run or of an outage goes to `event.error`, and is not logged too. Without one, it goes to `log`.

An outage is told once when it starts and once when it is over, whatever the number of polls or retries in between. `runWithEvent` gets `{ operation: 'tasks.poll', workerId, step, outcome: 'failed' }`, then `outcome: 'recovered'` when every step of the poll that failed works again. A step that starts to fail while another one does is part of the same outage. `LISTEN` does the same with `tasks.listen`, and the switches with `tasks.switches` while [some cannot be read](./getting-started.md#when-they-cannot-be-read). The steps of the poll are independent: a `reportBacklog` or an `onReclaimedInTx` that throws does not stop the worker from running tasks.

`runInSpan` receives the whole task row. `OutboxTelemetry` takes the type of that row, so your own columns are typed too:

```ts
import { trace } from '@opentelemetry/api'
import type { InferOutboxTaskRow } from 'adonis-outbox/drizzle'
import type { OutboxTelemetry } from 'adonis-outbox'
import type { outboxSchema } from '#database/outbox_schema'

export const spans: Partial<OutboxTelemetry<InferOutboxTaskRow<typeof outboxSchema>>> = {
  runInSpan: ({ attributes, name, task }, run) =>
    trace.getTracer('billing').startActiveSpan(name, async (span) => {
      span.setAttributes({ ...attributes, 'account.id': task.accountId ?? 'none' })

      try {
        return await run()
      } finally {
        span.end()
      }
    }),
}
```

Written straight in `defineConfig`, `telemetry` needs no type at all.

### Evlog

```ts
// app/services/outbox_telemetry.ts
import { trace } from '@opentelemetry/api'
import type { OutboxTelemetry } from 'adonis-outbox'
import { createLogger, log } from 'evlog'

export const outboxTelemetry: Partial<OutboxTelemetry> = {
  runWithEvent: async (fields, run) => {
    const event = createLogger(fields)

    try {
      return await run(event)
    } catch (error) {
      event.error(error instanceof Error ? error : String(error))
      throw error
    } finally {
      event.emit()
    }
  },
  log: ({ error, fields, level, message }) => {
    log[level]({ ...fields, message, error: error?.message })
  },
  getCorrelationId: () => trace.getActiveSpan()?.spanContext().traceId ?? null,
}
```

Then pass `telemetry: outboxTelemetry` to `defineConfig`. With `OutboxInstrumentation`, `getCorrelationId` as above also links a task to the request that recorded it: the task span carries that trace id as `task.trace_id`.

### Backlog gauges

A worker samples the queue only when `reportBacklog` is given:

```ts
import { metrics } from '@opentelemetry/api'
import type { OutboxTelemetry, TaskBacklogPoint } from 'adonis-outbox'

let backlog: TaskBacklogPoint[] = []

const meter = metrics.getMeter('billing')

meter.createObservableGauge('outbox.due').addCallback((gauge) => {
  for (const { due, kind } of backlog) {
    gauge.observe(due, { kind })
  }
})

meter.createObservableGauge('outbox.oldest_due', { unit: 's' }).addCallback((gauge) => {
  for (const { kind, oldestDueSeconds } of backlog) {
    gauge.observe(oldestDueSeconds, { kind })
  }
})

export const backlogTelemetry: Partial<OutboxTelemetry> = {
  reportBacklog: (points) => {
    backlog = points
  },
}
```

Alert on `oldest_due`: it rises whenever nobody is keeping up, whatever the reason. Tasks behind a switch that is off are counted in `held` and not in `due`, so they do not raise it. Every worker reports the whole queue, so take the maximum across workers, not the sum.

## Diagnostics channels

The engine publishes on `node:diagnostics_channel` tracing channels, which cost nothing without a subscriber. `OutboxInstrumentation` is built on them, and leaves out `inboxProcessChannel`: the request that received the message has its own span.

| Export                | Channel                       | Set on the message when it ends |
| --------------------- | ----------------------------- | ------------------------------- |
| `taskRecordChannel`   | `adonis_outbox.task.record`   | `recorded`                      |
| `taskExecuteChannel`  | `adonis_outbox.task.execute`  | `outcome`                       |
| `taskSettleChannel`   | `adonis_outbox.task.settle`   | `next`                          |
| `taskReclaimChannel`  | `adonis_outbox.task.reclaim`  | `expired`                       |
| `deliveryRunChannel`  | `adonis_outbox.delivery.run`  | `run`                           |
| `inboxProcessChannel` | `adonis_outbox.inbox.process` | `duplicate`                     |
| `switchChangeChannel` | `adonis_outbox.switch.change` | `status`                        |

```ts
import { tracingChannel } from 'node:diagnostics_channel'
import type { TaskExecuteMessage } from 'adonis-outbox'

const ignore = () => {}

tracingChannel<TaskExecuteMessage>('adonis_outbox.task.execute').subscribe({
  start: ignore,
  end: ignore,
  asyncStart: ignore,
  error: ignore,
  asyncEnd: ({ outcome, task }) => {
    console.log(task.kind, outcome?.type)
  },
})
```

## A dashboard

`outboxOverview.overview()` returns everything a status page needs: totals, one line per kind, open failures with how many times in a row each failed, clocks with their next run, switches with what each one holds, and attempts per hour and per day.

```ts
import { outboxOverview } from 'adonis-outbox/service'

const { clocks, failures, kinds, switches, totals } = await outboxOverview.overview({
  timeZone: 'Europe/Paris',
})

const late = kinds.filter((kind) => kind.late)
const off = switches.filter((own) => own.state !== 'enabled')

console.log(totals.failed, failures.length, clocks.length, late.length, off.length)
```

`failures` holds whole task rows, payloads included, and `switches` the reason and the actor of each change. Pick the fields you show.
