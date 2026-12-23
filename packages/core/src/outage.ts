import { emitsEvents } from './emits_events.js'
import type { JsonRecord } from './json.js'
import { noop } from './noop.js'
import type { OutboxLogEntry, OutboxTelemetry } from './telemetry.js'

/** One way the operation fails now. */
interface OutageFailure {
  error: unknown
  message: string
  /** The part of the operation that fails, when it has several. */
  step?: string
}

/**
 * A problem that may last: it is reported when it starts and when it ends, not each time it shows.
 * When several steps fail, they are one outage: it starts with the first and ends with the last.
 *
 * It goes to `runWithEvent`, or to `log` for a telemetry without wide events, never to both.
 */
export class Outage {
  private readonly failing = new Set<string | undefined>()

  constructor(
    private readonly input: {
      telemetry: Pick<OutboxTelemetry, 'log' | 'runWithEvent' | 'sanitizeError'>
      operation: string
      level: OutboxLogEntry['level']
      /** What the event and the log entry say it is about. */
      fields: JsonRecord
      recovered: string
    },
  ) {}

  async start({ error: cause, message, step }: OutageFailure) {
    const ongoing = this.failing.size > 0

    this.failing.add(step)

    if (ongoing) {
      return
    }

    const { level, operation, telemetry } = this.input
    const error = telemetry.sanitizeError(cause)
    const fields = step === undefined ? this.input.fields : { ...this.input.fields, step }

    if (!emitsEvents(telemetry)) {
      telemetry.log({ level, message, error, fields })

      return
    }

    await telemetry.runWithEvent({ operation, ...fields, outcome: 'failed' }, (event) =>
      event.error(error),
    )
  }

  /** The step works. Ends the outage once no other one fails. */
  async end(step?: string) {
    if (!this.failing.delete(step) || this.failing.size > 0) {
      return
    }

    const { fields, operation, recovered, telemetry } = this.input

    if (!emitsEvents(telemetry)) {
      telemetry.log({ level: 'info', message: recovered, fields })

      return
    }

    await telemetry.runWithEvent({ operation, ...fields, outcome: 'recovered' }, noop)
  }
}
