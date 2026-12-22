import type { DailyAttempts, HourlyAttempts, OpenFailure, OutboxAdapter } from './adapter.js'
import { resolveConfig } from './config.js'
import type { OutboxConfig } from './config.js'
import { summarizeKinds } from './overview.js'
import type { TaskKindCount, TaskKindSummary } from './overview.js'
import type { AnyTaskRegistry, OutboxTask, TaskClock, TaskKind } from './types.js'

export interface OverviewOptions<TRegistry> {
  /** The part of the registry to report on. Defaults to all of it. */
  kinds?: Partial<TRegistry>
  now?: Date
  /** How many open failures to list. They are all counted. */
  failureLimit?: number
  hoursWindowMs?: number
  daysWindowMs?: number
  timeZone?: string
}

export interface OverviewClock<TTask, TKind extends string = string> {
  kind: TKind
  switch: string | null
  switchEnabled: boolean | null
  rhythm: TaskClock
  /** The live standing task, or null before a worker armed it. */
  task: TTask | null
}

export interface OutboxOverviewReport<TTask, TKind extends string = string> {
  generatedAt: Date
  totals: {
    running: number
    queued: number
    waiting: number
    held: number
    failed: number
    /** Within the hours window, a day by default. */
    succeededLastDay: number
    failedLastDay: number
  }
  oldestDueAt: Date | null
  kinds: TaskKindSummary[]
  /** The open failures, last settled first, with how many times in a row each piece of work failed. */
  failures: (TTask & { failureCount: number })[]
  clocks: OverviewClock<TTask, TKind>[]
  hours: HourlyAttempts[]
  days: DailyAttempts[]
}

/** Reads the state of the whole queue, for a dashboard or a health check. */
export class OutboxOverview<
  TRegistry extends AnyTaskRegistry = AnyTaskRegistry,
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
> {
  private readonly registry: TRegistry
  private readonly adapter: OutboxAdapter<TTask, TTx, TExtraInput, TExtraFilters>
  private readonly config: ReturnType<typeof resolveConfig<TTask, TTx>>

  constructor(config: OutboxConfig<TRegistry, TTask, TTx, TExtraInput, TExtraFilters>) {
    this.registry = config.registry
    this.adapter = config.adapter
    this.config = resolveConfig<TTask, TTx>(config)
  }

  async overview(
    options: OverviewOptions<TRegistry> = {},
  ): Promise<OutboxOverviewReport<TTask, TaskKind<TRegistry>>> {
    const now = options.now ?? new Date()
    // SAFETY: a part of the registry holds definitions of the registry.
    const registry = (options.kinds ?? this.registry) as AnyTaskRegistry

    const [enabled, rows, open, standing, hours, days] = await Promise.all([
      this.config.switchProvider.enabledKeys(),
      this.countByKind({ now }),
      this.openFailures(),
      this.adapter.findStandingTasks(),
      this.attemptsByHour({ now, windowMs: options.hoursWindowMs }),
      this.attemptsByDay({ now, windowMs: options.daysWindowMs, timeZone: options.timeZone }),
    ])

    const kinds = summarizeKinds({
      rows,
      failures: open,
      registry,
      enabled,
      lastRuns: days,
      now,
      lateAfterMs: this.config.options.lateAfterMs,
    })

    const dueTimes = kinds.flatMap((kind) => (kind.oldestDueAt ? [kind.oldestDueAt.getTime()] : []))

    return {
      generatedAt: now,
      totals: {
        running: sum(kinds, (kind) => kind.running),
        queued: sum(kinds, (kind) => kind.queued),
        waiting: sum(kinds, (kind) => kind.waiting),
        held: sum(kinds, (kind) => kind.held),
        failed: open.length,
        succeededLastDay: sum(hours, (row) => row.succeeded),
        failedLastDay: sum(hours, (row) => row.failed),
      },
      oldestDueAt: dueTimes.length > 0 ? new Date(Math.min(...dueTimes)) : null,
      kinds,
      failures: await this.listFailures(
        open.slice(0, options.failureLimit ?? this.config.options.overviewFailureLimit),
      ),
      clocks: Object.entries(registry).flatMap(([kind, definition]) =>
        definition.clock
          ? [
              {
                // SAFETY: a key of the registry, just listed.
                kind: kind as TaskKind<TRegistry>,
                switch: definition.switch ?? null,
                switchEnabled: definition.switch ? enabled.has(definition.switch) : null,
                rhythm: definition.clock,
                task: standing.find((task) => task.kind === kind) ?? null,
              },
            ]
          : [],
      ),
      hours,
      days,
    }
  }

  /** The open tasks by kind, state and standing flag. */
  async countByKind(options: { now?: Date } = {}): Promise<TaskKindCount[]> {
    return await this.adapter.countByKind({ now: options.now ?? new Date() })
  }

  /** The failures nobody requeued, ignored or replaced with a newer run. */
  async openFailures(): Promise<OpenFailure[]> {
    return await this.adapter.findOpenFailures()
  }

  async attemptsByHour(options: { now?: Date; windowMs?: number } = {}): Promise<HourlyAttempts[]> {
    return await this.adapter.attemptsByHour({
      since: since(options.now, options.windowMs ?? this.config.options.overviewHoursWindowMs),
    })
  }

  async attemptsByDay(
    options: { now?: Date; windowMs?: number; timeZone?: string } = {},
  ): Promise<DailyAttempts[]> {
    return await this.adapter.attemptsByDay({
      since: since(options.now, options.windowMs ?? this.config.options.overviewDaysWindowMs),
      timeZone: options.timeZone ?? this.config.options.overviewTimeZone,
    })
  }

  private async listFailures(open: OpenFailure[]) {
    if (open.length === 0) {
      return []
    }

    const rows = await this.adapter.findTasks(open.map((failure) => failure.id))
    const tasks = new Map(rows.map((task) => [task.id, task]))

    return open.flatMap((failure) => {
      const task = tasks.get(failure.id)

      return task ? [{ ...task, failureCount: failure.failures }] : []
    })
  }
}

const since = (now: Date | undefined, windowMs: number) =>
  new Date((now ?? new Date()).getTime() - windowMs)

const sum = <TRow>(rows: readonly TRow[], value: (row: TRow) => number) =>
  rows.reduce((total, row) => total + value(row), 0)
