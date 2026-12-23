import { toError } from './errors.js'
import type { JsonRecord } from './json.js'
import { noop } from './noop.js'
import type { OutboxTask, TaskBacklogPoint, TaskOutcome } from './types.js'

export type TelemetryAttributes = Record<string, string | number | boolean>

/** One wide event, filled in while its operation runs. */
export interface OutboxEvent {
  /** Merges fields into the event. */
  set: (fields: JsonRecord) => void
  error: (error: Error) => void
}

export interface OutboxLogEntry {
  level: 'info' | 'warn' | 'error'
  message: string
  error?: Error
  fields?: JsonRecord
}

/**
 * Where the engine reports what it does. Every method defaults to doing nothing. `TTask` is a task
 * row with the application's own columns.
 */
export interface OutboxTelemetry<TTask extends OutboxTask = OutboxTask> {
  /** Runs a task in its own span. `task` lets an application add its own columns to it. */
  runInSpan: <T>(
    span: { name: string; kind: 'consumer'; attributes: TelemetryAttributes; task: TTask },
    run: () => Promise<T>,
  ) => Promise<T>
  addSpanEvent: (name: string, attributes?: TelemetryAttributes) => void
  tagSpan: (attributes: TelemetryAttributes) => void
  failSpan: (reason: string) => void
  /**
   * Runs an operation and emits one wide event for it, which starts with `fields`. An operation that
   * fails tells its error to `event.error` and does not throw here.
   */
  runWithEvent: <T>(fields: JsonRecord, run: (event: OutboxEvent) => T | Promise<T>) => Promise<T>
  /**
   * A problem the engine lives through, or the end of one. An outage is told once, then its end. What
   * an event already tells is not logged: only a telemetry without `runWithEvent` gets it here.
   */
  log: (entry: OutboxLogEntry) => void
  /** Stored as the `traceId` of the tasks and attempts written now. */
  getCorrelationId: () => string | null
  /** What is recording a task now, such as `task:<id>` or `user:<id>`. */
  getActiveCause: (traceId: string | null) => string | null
  /** A worker's latest queue sample, for gauges. */
  reportBacklog: (points: TaskBacklogPoint[]) => void
  /** Turns whatever was thrown into an error that is safe to store and log. */
  sanitizeError: (cause: unknown) => Error
  /** Removes what must not be stored from an outcome, before anything reports or settles it. */
  redactOutcome: <TOutcome extends TaskOutcome<any>>(outcome: TOutcome) => TOutcome
}

const NOOP_EVENT: OutboxEvent = { set: noop, error: noop }

export const noopTelemetry: OutboxTelemetry = {
  runInSpan: (_span, run) => run(),
  addSpanEvent: noop,
  tagSpan: noop,
  failSpan: noop,
  runWithEvent: async (_fields, run) => await run(NOOP_EVENT),
  log: noop,
  getCorrelationId: () => null,
  getActiveCause: () => null,
  reportBacklog: noop,
  sanitizeError: toError,
  redactOutcome: (outcome) => outcome,
}

/** Whether the telemetry has this method. A key given as `undefined` counts as left out. */
const hasMethod = (
  telemetry: Partial<OutboxTelemetry<any>>,
  property: PropertyKey,
): property is keyof OutboxTelemetry =>
  // SAFETY: only read to learn whether it is a method, whatever the property is.
  typeof telemetry[property as keyof OutboxTelemetry] === 'function'

/** The given telemetry, with the methods it leaves out doing nothing. Its methods keep their `this`. */
export const resolveTelemetry = <TTask extends OutboxTask = OutboxTask>(
  telemetry: Partial<OutboxTelemetry<TTask>> = {},
): OutboxTelemetry<TTask> =>
  new Proxy(noopTelemetry, {
    get: (defaults, property) => {
      if (!hasMethod(telemetry, property)) {
        return hasMethod(defaults, property) ? defaults[property] : undefined
      }

      const method = telemetry[property]

      // A default stays the same function, so `emitsEvents` knows it in a telemetry resolved twice.
      return method === defaults[property] ? method : method?.bind(telemetry)
    },
  })
