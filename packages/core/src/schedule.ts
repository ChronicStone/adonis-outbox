import { DEFAULT_RETRY_LADDER_MS } from './constants.js'
import type { TaskClock } from './types.js'

const DAY_MS = 24 * 60 * 60 * 1000
const TIME_OF_DAY = /^(?<hour>[01]?\d|2[0-3]):(?<minute>[0-5]\d)$/u

/** One per time zone: making a formatter costs a hundred times more than using it. */
const formatters = new Map<string, Intl.DateTimeFormat>()

const formatterOf = (timeZone: string) => {
  const known = formatters.get(timeZone)

  if (known) {
    return known
  }

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

  formatters.set(timeZone, formatter)

  return formatter
}

/** What a clock on the wall shows in the time zone, written as if it were UTC. */
const wallClockMs = (input: { date: Date; timeZone: string }) => {
  const parts = new Map(
    formatterOf(input.timeZone)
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

const timeOfDay = (value: string) => {
  const time = TIME_OF_DAY.exec(value)?.groups

  if (!time) {
    throw new RangeError(`A clock runs at HH:MM, not at "${value}".`)
  }

  return { hour: Number(time.hour), minute: Number(time.minute) }
}

const nextDailyRun = (clock: Extract<TaskClock, { dailyAt: string }>, after: Date) => {
  const { hour, minute } = timeOfDay(clock.dailyAt)
  const today = new Date(wallClockMs({ date: after, timeZone: clock.timeZone }))

  const wallMs = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
    hour,
    minute,
  )

  const candidate = zonedInstant({ wallMs, timeZone: clock.timeZone })

  return candidate > after
    ? candidate
    : zonedInstant({ wallMs: wallMs + DAY_MS, timeZone: clock.timeZone })
}

const nextMonthlyRun = (clock: Extract<TaskClock, { monthlyOn: number }>, after: Date) => {
  const { hour, minute } = timeOfDay(clock.at)

  if (!Number.isInteger(clock.monthlyOn) || clock.monthlyOn < 1 || clock.monthlyOn > 31) {
    throw new RangeError(`A clock runs on a day from 1 to 31, not on ${clock.monthlyOn}.`)
  }

  const today = new Date(wallClockMs({ date: after, timeZone: clock.timeZone }))
  const year = today.getUTCFullYear()

  const runIn = (month: number) => {
    // Day 0 of the next month is the last day of this one.
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()

    return zonedInstant({
      wallMs: Date.UTC(year, month, Math.min(clock.monthlyOn, lastDay), hour, minute),
      timeZone: clock.timeZone,
    })
  }

  const thisMonth = runIn(today.getUTCMonth())

  return thisMonth > after ? thisMonth : runIn(today.getUTCMonth() + 1)
}

/** The first run of the clock strictly after `after`. */
export const nextClockRun = (clock: TaskClock, after: Date): Date => {
  if ('every' in clock) {
    return new Date(after.getTime() + clock.every)
  }

  return 'monthlyOn' in clock ? nextMonthlyRun(clock, after) : nextDailyRun(clock, after)
}

/** The wait before the next retry, or null once the ladder is used up. */
export const retryDelayMs = (
  attempts: number,
  ladder: readonly number[] = DEFAULT_RETRY_LADDER_MS,
): number | null => ladder[attempts] ?? null
