import { OutboxError } from '@adonis-outbox/core'
import type { OutboxOverviewReport, OutboxTask, SwitchEffectiveState } from '@adonis-outbox/core'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { formatDate, publicSwitch, switchState } from '../switch_report.js'

const isTimeZone = (timeZone: string) => {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone }))
  } catch {
    return false
  }
}

const UNITS = [
  ['d', 86_400],
  ['h', 3600],
  ['m', 60],
] as const

/** `3h`, `12m` or `40s`: enough to see whether the queue is late. */
const age = (since: Date | null, now: Date) => {
  if (!since) {
    return '-'
  }

  const seconds = Math.max(0, Math.round((now.getTime() - since.getTime()) / 1000))
  const unit = UNITS.find(([, size]) => seconds >= size)

  return unit ? `${Math.floor(seconds / unit[1])}${unit[0]}` : `${seconds}s`
}

/**
 * The report without the payloads and results of the tasks, nor why and by whom a switch was changed:
 * they may hold personal data.
 */
const publicReport = (report: OutboxOverviewReport<OutboxTask>) => ({
  ...report,
  failures: report.failures.map((task) => ({
    id: task.id,
    kind: task.kind,
    key: task.key,
    code: task.code,
    failureCount: task.failureCount,
    settledAt: task.settledAt,
  })),
  clocks: report.clocks.map(({ task, ...clock }) => ({
    ...clock,
    nextRunAt: task?.runAt ?? null,
    lastOkAt: task?.lastOkAt ?? null,
  })),
  switches: report.switches.map((status) => ({
    ...publicSwitch(status),
    held: status.held,
    running: status.running,
  })),
})

export default class OutboxStatus extends BaseCommand {
  static override commandName = 'outbox:status'
  static override description = 'Show what the outbox holds: due, running, waiting and failed tasks'
  static override options: CommandOptions = { startApp: true }

  @flags.boolean({ description: 'Print the whole report as JSON' })
  declare json?: boolean

  @flags.string({ description: 'Time zone the daily counts are grouped in, such as Europe/Paris' })
  declare timezone?: string

  override async run(): Promise<void> {
    if (this.timezone !== undefined && !isTimeZone(this.timezone)) {
      throw new OutboxError(`"${this.timezone}" is not a time zone.`, {
        code: 'E_OUTBOX_TIMEZONE',
      })
    }

    const [outbox, overview] = await Promise.all([
      this.app.container.make('outbox'),
      this.app.container.make('outbox.overview'),
    ])

    const [workerOnline, report] = await Promise.all([
      outbox.workerOnline(),
      overview.overview({ timeZone: this.timezone }),
    ])

    if (this.json) {
      this.logger.log(JSON.stringify({ workerOnline, ...publicReport(report) }, null, 2))

      return
    }

    this.#print(report, workerOnline)
  }

  #print(report: OutboxOverviewReport<OutboxTask>, workerOnline: boolean) {
    const { failures, generatedAt, kinds, oldestDueAt, totals } = report
    const table = this.ui.table()

    table.head(['Kind', 'Due', 'Running', 'Waiting', 'Held', 'Failed', 'Oldest due'])

    for (const kind of kinds) {
      table.row([
        kind.registered ? kind.kind : `${kind.kind} (not registered)`,
        String(kind.queued),
        String(kind.running),
        String(kind.waiting),
        String(kind.held),
        String(kind.failed),
        kind.late
          ? this.colors.red(age(kind.oldestDueAt, generatedAt))
          : age(kind.oldestDueAt, generatedAt),
      ])
    }

    table.render()
    this.logger.log(
      [
        `Total: ${totals.queued} due`,
        `${totals.running} running`,
        `${totals.waiting} waiting`,
        `${totals.held} held`,
        `${totals.failed} failed`,
        `oldest due ${age(oldestDueAt, generatedAt)}`,
      ].join(', '),
    )

    this.#printSwitches(report.switches)

    if (failures.length > 0) {
      const failed = this.ui.table()

      failed.head(['Failed task', 'Key', 'Code', 'Times', 'Since', 'Id'])

      for (const task of failures) {
        failed.row([
          task.kind,
          task.key,
          task.code ?? '-',
          String(task.failureCount),
          age(task.settledAt, generatedAt),
          task.id,
        ])
      }

      failed.render()
    }

    if (workerOnline) {
      this.logger.success('A worker is online')
    } else {
      this.logger.warning('No worker is online. Start one with "node ace outbox:run"')
    }
  }

  #printSwitches(switches: OutboxOverviewReport<OutboxTask>['switches']) {
    if (switches.length === 0) {
      return
    }

    const table = this.ui.table()

    table.head(['Switch', 'State', 'Held', 'Running', 'Until', 'Reason'])

    for (const status of switches) {
      table.row([
        status.key,
        switchState(status, this.colors),
        String(status.held),
        String(status.running),
        formatDate(status.until),
        status.reason ?? '-',
      ])
    }

    table.render()

    const keysOf = (state: SwitchEffectiveState) =>
      switches.flatMap((status) => (status.state === state ? status.key : [])).join(', ')

    const disabled = keysOf('disabled')
    const unavailable = keysOf('unavailable')

    if (disabled) {
      this.logger.warning(`Switched off: ${disabled}. The tasks of their kinds stay queued`)
    }

    if (unavailable) {
      this.logger.warning(`Switches that cannot be read: ${unavailable}`)
    }
  }
}
