# Observability

Start with `node ace outbox:status` to see whether work is waiting, paused or failing. To investigate a particular attempt or react to a change, choose the integration that fits the question.

| Use                       | For                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `node ace outbox:status`  | A look at the queue and the switches from a terminal, or as JSON with `--json`       |
| `adonis-outbox/otel`      | Trace database work and provider calls under a task attempt.                         |
| AdonisJS events and hooks | Send alerts or record follow-up tasks when the queue changes.                        |
| `telemetry`               | Connect your logger, supply correlation IDs, redact errors and report queue metrics. |

Use `outbox:status` to check each task kind and see which switches are holding work. Run `node ace outbox:switches` for the switch defaults, affected kinds and storage details. It exits with status 1 if a switch is unreadable. The JSON reports omit payloads, switch reasons and operator IDs.

## OpenTelemetry

Register `OutboxInstrumentation` with your SDK before the application starts.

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
| `outbox.reclaim`       | A scan that reclaimed tasks or encountered an error. Empty scans produce no span.                 |
| `delivery <name>`      | One run of a [DeliveryRunner](./delivery-runner.md).                                              |
| `outbox.switch.change` | An operator enabled, disabled or reset a [switch](./getting-started.md#hold-tasks-with-switches). |

Filter task spans by `task.id`, `task.kind` or `task.key`. Inspect `task.attempt`, `task.outcome` and `task.code` alongside the `retry.scheduled`, `wait` and `lease.lost` events. Switch spans include `switch.key`, `switch.action`, `switch.actor_id` and `switch.state`. The instrumentation omits payloads, results and switch reasons.

With `@opentelemetry/api` 1.10 or later, spans created inside the handler appear under the task span. If you also implement `telemetry.runInSpan`, each attempt can appear twice.

## Events

Register listeners on the AdonisJS emitter in the process where the work happens.

| Event                   | When                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `outbox:recorded`       | Tasks were recorded. With `transactional: true`, your transaction has not committed yet.   |
| `outbox:settled`        | The worker saved an attempt. Check `next.state` to see whether the task will run again.    |
| `outbox:reclaimed`      | A worker recovered tasks whose leases expired.                                             |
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

Events originate in the process that did the work. For a switch change, that’s usually the web server or Ace command. An override expiring at `until` doesn’t emit a new event.

## Hooks

A hook such as `onSettledInTx` runs in the transaction that updates the task. Throwing rolls the update back, so a worker can recover the task after the lease expires. On success, the return value reaches `onSettled` as `txResult` after commit.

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

For expired leases, use `onReclaimedInTx` and `onReclaimed`. A task that fails during recovery bypasses the settlement hooks, so cover both paths if you need to capture every failure. Errors from post-commit hooks are logged and can’t undo the transaction.

To resolve services through the container, supply `hooks`, `telemetry` or `delivery` as a factory such as `async (app) => ({ ... })`.

## Telemetry

Implement the parts of `OutboxTelemetry` that your logging and metrics stack needs.

| Method                                             | Purpose                                                                                         |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `runWithEvent`                                     | One wide event for each run, reclaim, and outage of the polling, of `LISTEN` or of the switches |
| `log`                                              | Reports warnings and errors outside those events, including failed hooks.                       |
| `getCorrelationId`                                 | Stored as `traceId` on the tasks and attempts written now                                       |
| `getActiveCause`                                   | Stored as `causedBy` on a recorded task, such as `user:12` or `task:<id>`                       |
| `reportBacklog`                                    | A sample of the queue every 30 seconds, per kind                                                |
| `sanitizeError`                                    | Turns what was thrown into an error that is safe to store and log                               |
| `redactOutcome`                                    | Removes what must not be stored from an outcome, before it is settled or traced                 |
| `runInSpan`, `tagSpan`, `failSpan`, `addSpanEvent` | Your own spans, instead of `OutboxInstrumentation`                                              |

By default, warnings go to the AdonisJS logger. If you supply a custom `telemetry` object, include `log` to keep receiving them.

With `runWithEvent`, the worker attaches a run or outage error to `event.error`. Otherwise it reports the error through `log`. Using one path avoids duplicate reports.

A polling outage starts with a single `tasks.poll` event containing `workerId`, `step` and `outcome: 'failed'`. Further failures belong to the same outage until all affected steps recover. The worker then emits one `outcome: 'recovered'` event. Listener and switch outages follow the same pattern under `tasks.listen` and `tasks.switches`.

Pass your task row type to `OutboxTelemetry` to access custom columns inside `runInSpan`.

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

When you define `telemetry` inline in `defineConfig`, TypeScript infers the type.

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

Pass `telemetry: outboxTelemetry` to `defineConfig`. With `OutboxInstrumentation`, `getCorrelationId` lets you find the originating request’s trace ID on the task span as `task.trace_id`.

### Backlog gauges

Configure `reportBacklog` to enable queue sampling. The worker reports one `TaskBacklogPoint` per task kind.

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

Alert on `oldest_due` to catch workers falling behind. Check `held` separately because paused tasks don’t increase the age of the oldest due task. Each worker samples the entire queue, so take the maximum across workers to avoid double counting.

## Diagnostics channels

The outbox publishes tracing events through `node:diagnostics_channel`. `OutboxInstrumentation` subscribes to the channels below except `inboxProcessChannel`, since the incoming request already has a span.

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

Use `outboxOverview.overview()` to display queue totals, per-kind counts, consecutive failures, upcoming clock runs, paused tasks and attempt history by hour or day.

```ts
import { outboxOverview } from 'adonis-outbox/service'

const { clocks, failures, kinds, switches, totals } = await outboxOverview.overview({
  timeZone: 'Europe/Paris',
})

const late = kinds.filter((kind) => kind.late)
const off = switches.filter((own) => own.state !== 'enabled')

console.log(totals.failed, failures.length, clocks.length, late.length, off.length)
```

Return only the fields your dashboard needs. The failure list includes task payloads and the switch report can expose operator IDs and reasons.
