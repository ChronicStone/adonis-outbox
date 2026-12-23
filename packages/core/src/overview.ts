import { DEFAULT_OUTBOX_OPTIONS, TASK_STATES } from './constants.js'
import type { SwitchEffectiveState, SwitchStatus } from './outbox_switches.js'
import { switchKeyOf } from './switch_keys.js'
import type {
  AnyTaskKindDefinition,
  AnyTaskRegistry,
  TaskBacklogPoint,
  TaskState,
} from './types.js'

/** The open tasks of one kind, state and standing flag. */
export interface TaskKindCount {
  kind: string
  state: TaskState
  standing: boolean
  total: number
  /** How many are past their run time. */
  due: number
  oldestDueAt: Date | null
}

export interface TaskKindSummary {
  kind: string
  /** False for a kind found in the database that the registry no longer knows. */
  registered: boolean
  switch: string | null
  /** False too when the switches could not be read. `switchState` tells the two apart. */
  switchEnabled: boolean | null
  /** Null for a kind without a switch. */
  switchState: SwitchEffectiveState | null
  clock: boolean
  running: number
  /** Due and claimable. */
  queued: number
  /** Scheduled for later, standing tasks left out. */
  waiting: number
  /** Queued behind a switch that is off, or that could not be read. */
  held: number
  failed: number
  lastRunAt: Date | null
  oldestDueAt: Date | null
  late: boolean
}

/** A switch, with the tasks of its kinds. */
export type OverviewSwitch<TKey extends string = string> = SwitchStatus<TKey> & {
  held: number
  running: number
}

/** The switch of a kind and what it says now. One that `states` leaves out could not be read. */
export const describeSwitch = (
  definition: AnyTaskKindDefinition | undefined,
  states: ReadonlyMap<string, SwitchEffectiveState>,
) => {
  const key = switchKeyOf(definition)
  const switchState = key === null ? null : (states.get(key) ?? 'unavailable')

  return {
    switch: key,
    switchEnabled: switchState === null ? null : switchState === 'enabled',
    switchState,
  }
}

export const summarizeKinds = (input: {
  rows: readonly TaskKindCount[]
  registry: AnyTaskRegistry
  /** What each switch says now. One left out could not be read, and holds its kinds. */
  switchStates: ReadonlyMap<string, SwitchEffectiveState>
  failures: readonly { kind: string }[]
  lastRuns: readonly { kind: string; lastAt: Date }[]
  now: Date
  lateAfterMs?: number
}): TaskKindSummary[] => {
  const lateAfterMs = input.lateAfterMs ?? DEFAULT_OUTBOX_OPTIONS.lateAfterMs

  const kinds = [
    ...new Set([
      ...Object.keys(input.registry),
      ...input.rows.map((row) => row.kind),
      ...input.failures.map((failure) => failure.kind),
    ]),
  ]

  return kinds.toSorted().map((kind) => {
    const definition = input.registry[kind]
    const ownSwitch = describeSwitch(definition, input.switchStates)
    const counts = { running: 0, queued: 0, waiting: 0, held: 0 }
    let oldestDueAt: Date | null = null
    let lastRunAt: Date | null = null

    for (const run of input.lastRuns) {
      if (run.kind === kind && (!lastRunAt || run.lastAt > lastRunAt)) {
        lastRunAt = run.lastAt
      }
    }

    for (const row of input.rows) {
      if (row.kind !== kind) {
        continue
      }

      if (row.state === TASK_STATES.RUNNING) {
        counts.running += row.total
      } else if (row.state === TASK_STATES.QUEUED && ownSwitch.switchEnabled === false) {
        counts.held += row.total
      } else if (row.state === TASK_STATES.QUEUED) {
        counts.queued += row.due
        counts.waiting += row.standing ? 0 : row.total - row.due

        if (row.oldestDueAt && (!oldestDueAt || row.oldestDueAt < oldestDueAt)) {
          ;({ oldestDueAt } = row)
        }
      }
    }

    return {
      kind,
      registered: definition !== undefined,
      ...ownSwitch,
      clock: definition?.clock !== undefined,
      ...counts,
      failed: input.failures.filter((failure) => failure.kind === kind).length,
      lastRunAt,
      oldestDueAt,
      late: oldestDueAt !== null && input.now.getTime() - oldestDueAt.getTime() > lateAfterMs,
    }
  })
}

/** The queue sample a worker hands to the backlog gauges. */
export const taskBacklogPoints = (
  kinds: readonly TaskKindSummary[],
  now: Date,
): TaskBacklogPoint[] =>
  kinds.map((kind) => ({
    kind: kind.kind,
    due: kind.queued,
    scheduled: kind.waiting,
    running: kind.running,
    held: kind.held,
    oldestDueSeconds: kind.oldestDueAt
      ? Math.max(0, Math.round((now.getTime() - kind.oldestDueAt.getTime()) / 1000))
      : 0,
  }))
