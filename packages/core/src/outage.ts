import type { JsonRecord } from './json.js'
import { noop } from './noop.js'
import type { OutboxLogEntry, OutboxTelemetry } from './telemetry.js'

/** A problem that may last: it is reported when it starts and when it ends, not each time it shows. */
export class Outage {
  private ongoing = false

  constructor(
    private readonly input: {
      telemetry: Pick<OutboxTelemetry, 'log' | 'runWithEvent' | 'sanitizeError'>
      level: OutboxLogEntry['level']
      /** What the event and the log entry say it is about. */
      fields: JsonRecord
      failed: string
      recovered: string
    },
  ) {}

  async start(cause: unknown) {
    if (this.ongoing) {
      return
    }

    const { failed, fields, level, telemetry } = this.input
    const error = telemetry.sanitizeError(cause)

    this.ongoing = true
    telemetry.log({ level, message: failed, error, fields })
    await telemetry.runWithEvent(fields, (event) => {
      event.error(error)
      event.set({ outcome: 'failed' })
    })
  }

  async end() {
    if (!this.ongoing) {
      return
    }

    const { fields, recovered, telemetry } = this.input

    this.ongoing = false
    telemetry.log({ level: 'info', message: recovered, fields })
    await telemetry.runWithEvent({ ...fields, outcome: 'recovered' }, noop)
  }
}
