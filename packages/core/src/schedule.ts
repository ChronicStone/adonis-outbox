import { DEFAULT_RETRY_LADDER_MS } from './constants.js'
import type { TaskClock } from './types.js'

const DAY_MS = 24 * 60 * 60 * 1000
const DAILY_AT = /^(?<hour>[01]?\d|2[0-3]):(?<minute>[0-5]\d)$/u

/** What a clock on the wall shows in the time zone, written as if it were UTC. */
const wallClockMs = (input: { date: Date; timeZone: string }) => {
  const parts = new Map(
    new Intl.DateTimeFormat('en-US', {
      timeZone: input.timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(input.date)
      .map((part) => [part.type, Number(part.value)]),
  )

  return Date.UTC(
    parts.get('year') ?? 0,
    (parts.get('month') ?? 1) - 1,
    parts.get('day') ?? 1,
    parts.get('hour') ?? 0,
    parts.get('minute') ?? 0,
    parts.get('second') ?? 0,
  )
}

/** The instant a wall clock shows this time. The second pass corrects a guess across a DST change. */
const zonedInstant = (input: { wallMs: number; timeZone: string }) => {
  const firstGuess =
    input.wallMs -
    (wallClockMs({ date: new Date(input.wallMs), timeZone: input.timeZone }) - input.wallMs)

  return new Date(
    input.wallMs -
      (wallClockMs({ date: new Date(firstGuess), timeZone: input.timeZone }) - firstGuess),
  )
}

/** The first run of the clock strictly after `after`. */
export const nextClockRun = (clock: TaskClock, after: Date): Date => {
  if ('every' in clock) {
    return new Date(after.getTime() + clock.every)
  }

  const time = DAILY_AT.exec(clock.dailyAt)?.groups

  if (!time) {
    throw new RangeError(`A clock runs at HH:MM, not at "${clock.dailyAt}".`)
  }

  const today = new Date(wallClockMs({ date: after, timeZone: clock.timeZone }))

  const wallMs = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
    Number(time.hour),
    Number(time.minute),
  )

  const candidate = zonedInstant({ wallMs, timeZone: clock.timeZone })

  return candidate > after
    ? candidate
    : zonedInstant({ wallMs: wallMs + DAY_MS, timeZone: clock.timeZone })
}

/** The wait before the next retry, or null once the ladder is used up. */
export const retryDelayMs = (
  attempts: number,
  ladder: readonly number[] = DEFAULT_RETRY_LADDER_MS,
): number | null => ladder[attempts] ?? null
