import { describe, expect, test } from 'vite-plus/test'
import { nextClockRun, retryDelayMs } from '../src/index.js'
import type { TaskClock } from '../src/index.js'

const nextRun = (clock: TaskClock, after: string) =>
  nextClockRun(clock, new Date(after)).toISOString()

describe('a daily clock in Paris', () => {
  const FOUR_AM = { dailyAt: '04:00', timeZone: 'Europe/Paris' }

  test.each([
    ['summer, later today', '2026-07-01T01:00:00Z', '2026-07-01T02:00:00.000Z'],
    ['summer, tomorrow', '2026-07-01T02:30:00Z', '2026-07-02T02:00:00.000Z'],
    ['winter', '2026-12-01T10:00:00Z', '2026-12-02T03:00:00.000Z'],
    ['the spring change', '2026-03-28T05:00:00Z', '2026-03-29T02:00:00.000Z'],
    ['the day after the spring change', '2026-03-29T02:00:00Z', '2026-03-30T02:00:00.000Z'],
    ['the autumn change', '2026-10-24T05:00:00Z', '2026-10-25T03:00:00.000Z'],
    ['the day after the autumn change', '2026-10-25T03:30:00Z', '2026-10-26T03:00:00.000Z'],
    ['the turn of the year', '2026-12-31T23:30:00Z', '2027-01-01T03:00:00.000Z'],
  ])('keeps its local hour: %s', (_name, after, expected) => {
    expect(nextRun(FOUR_AM, after)).toBe(expected)
  })

  test('is strict: the run that just started is not the next one', () => {
    expect(nextRun(FOUR_AM, '2026-07-01T02:00:00Z')).toBe('2026-07-02T02:00:00.000Z')
  })

  test('runs once on the day its hour does not exist, right after the gap', () => {
    const halfPastTwo = { dailyAt: '02:30', timeZone: 'Europe/Paris' }

    expect(nextRun(halfPastTwo, '2026-03-28T12:00:00Z')).toBe('2026-03-29T01:30:00.000Z')
    expect(nextRun(halfPastTwo, '2026-03-29T01:30:00Z')).toBe('2026-03-30T00:30:00.000Z')
  })

  test('runs once on the day its hour comes twice', () => {
    const halfPastTwo = { dailyAt: '02:30', timeZone: 'Europe/Paris' }
    const first = nextRun(halfPastTwo, '2026-10-24T12:00:00Z')

    expect(first).toBe('2026-10-25T01:30:00.000Z')
    expect(nextRun(halfPastTwo, first)).toBe('2026-10-26T01:30:00.000Z')
  })
})

describe('a monthly clock in Paris', () => {
  const FIRST = { monthlyOn: 1, at: '08:00', timeZone: 'Europe/Paris' }

  test.each([
    ['later this month', '2026-07-01T05:59:59Z', '2026-07-01T06:00:00.000Z'],
    [
      'strictly after the run that just started',
      '2026-07-01T06:00:00Z',
      '2026-08-01T06:00:00.000Z',
    ],
    ['across the autumn change', '2026-10-01T06:00:00Z', '2026-11-01T07:00:00.000Z'],
    ['across the turn of the year', '2026-12-23T10:00:00Z', '2027-01-01T07:00:00.000Z'],
    ['when the local month is ahead of UTC', '2026-06-30T22:30:00Z', '2026-07-01T06:00:00.000Z'],
  ])('keeps its day and local hour: %s', (_name, after, expected) => {
    expect(nextRun(FIRST, after)).toBe(expected)
  })

  test('runs on the last day of a month too short for it, once', () => {
    const last = { ...FIRST, monthlyOn: 31 }
    const february = nextRun(last, '2027-01-31T07:00:00Z')

    expect(february).toBe('2027-02-28T07:00:00.000Z')
    expect(nextRun(last, february)).toBe('2027-03-31T06:00:00.000Z')
    expect(nextRun(last, '2028-02-01T00:00:00Z')).toBe('2028-02-29T07:00:00.000Z')
  })
})

test.each([0, 32, 1.5, Number.NaN])('refuses %s as a day of the month', (monthlyOn) => {
  expect(() => nextClockRun({ monthlyOn, at: '08:00', timeZone: 'UTC' }, new Date())).toThrow(
    RangeError,
  )
})

test('follows the local day of a zone far from UTC', () => {
  expect(nextRun({ dailyAt: '00:15', timeZone: 'Pacific/Auckland' }, '2026-06-30T12:10:00Z')).toBe(
    '2026-06-30T12:15:00.000Z',
  )
  expect(
    nextRun({ dailyAt: '23:45', timeZone: 'America/Los_Angeles' }, '2026-07-01T06:50:00Z'),
  ).toBe('2026-07-02T06:45:00.000Z')
})

test('spaces an interval clock from the previous run', () => {
  expect(nextClockRun({ every: 3_600_000 }, new Date('2026-10-01T10:15:00Z'))).toStrictEqual(
    new Date('2026-10-01T11:15:00Z'),
  )
})

test.each(['4am', '24:00', '12:60', ''])('refuses "%s" as a time of day', (dailyAt) => {
  expect(() => nextClockRun({ dailyAt, timeZone: 'UTC' }, new Date())).toThrow(RangeError)
  expect(() => nextClockRun({ monthlyOn: 1, at: dailyAt, timeZone: 'UTC' }, new Date())).toThrow(
    RangeError,
  )
})

test('follows the retry ladder and stops after its last step', () => {
  expect([0, 1, 2, 3, 4, 5, 6, 7].map((attempts) => retryDelayMs(attempts))).toStrictEqual([
    60_000,
    300_000,
    1_800_000,
    7_200_000,
    21_600_000,
    43_200_000,
    86_400_000,
    null,
  ])
  expect(retryDelayMs(1, [5])).toBeNull()
})
