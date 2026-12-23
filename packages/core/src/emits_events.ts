import { noopTelemetry } from './telemetry.js'
import type { OutboxTelemetry } from './telemetry.js'

/** Whether the application gave its own `runWithEvent`. What an event tells is then not logged too. */
export const emitsEvents = (telemetry: Pick<OutboxTelemetry, 'runWithEvent'>): boolean =>
  telemetry.runWithEvent !== noopTelemetry.runWithEvent
