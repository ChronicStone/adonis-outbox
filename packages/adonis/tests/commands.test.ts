import { createMemoryAdapter } from '@adonis-outbox/core'
import type { ApplicationService } from '@adonisjs/core/types'
import { describe, expect, test, vi } from 'vite-plus/test'
import { getCommand, getMetaData } from '../src/commands/main.js'
import OutboxRun from '../src/commands/outbox_run.js'
import OutboxStatus from '../src/commands/outbox_status.js'
import { drivers } from '../src/drivers.js'
import type { OutboxConfig } from '../src/types.js'
import Mailer from './fixtures/app/mailer.js'
import type { ExtraColumns } from './fixtures/app/tasks.js'
import { createApp, until } from './support.js'

const mail = { kind: 'mail.send', createdBy: 'test', payload: { to: 'ada@example.com' } } as const
const report = { kind: 'report.build', createdBy: 'test', payload: { day: '2026-01-02' } } as const

const createConsole = async (outbox: Partial<OutboxConfig<any, any, any, any, any>> = {}) => {
  const adapter = createMemoryAdapter<ExtraColumns>()

  const app = await createApp({
    environment: 'console',
    outbox: { driver: drivers.custom(() => ({ adapter })), ...outbox },
  })

  const ace = await app.container.make('ace')

  ace.ui.switchMode('raw')

  return {
    adapter,
    app,
    ace,
    outbox: await app.container.make('outbox'),
    output: () =>
      ace.ui.logger
        .getLogs()
        .map((log) => log.message)
        .join('\n'),
  }
}

/** A task whose worker died: its lease is already over. */
const loseTask = async ({ adapter, outbox }: Awaited<ReturnType<typeof createConsole>>) => {
  await outbox.record({ ...mail, key: 'lost' })
  await adapter.claimTask({
    kinds: ['mail.send'],
    claimToken: 'token',
    leaseUntil: new Date(Date.now() - 1),
    workerId: 'dead',
    now: new Date(),
  })
}

/** Runs the command until the application terminates, as a signal makes it do. */
const runUntil = async (
  context: Awaited<ReturnType<typeof createConsole>>,
  flags: string[],
  check: () => boolean | Promise<boolean>,
  stop: (app: ApplicationService) => void = (app) => {
    app.terminate().catch(() => null)
  },
) => {
  const worker = await context.app.container.make('outbox.worker')
  const start = vi.spyOn(worker, 'start')
  const running = context.ace.exec('outbox:run', flags)

  await until(check)
  stop(context.app)

  return { command: await running, start: start.mock.calls[0]?.[0] }
}

describe('loader', () => {
  test('lists the commands', async () => {
    const commands = await getMetaData()

    expect(commands.map((command) => command.commandName)).toStrictEqual([
      'make:task',
      'outbox:reclaim',
      'outbox:run',
      'outbox:status',
    ])
    expect(commands.find((command) => command.commandName === 'outbox:run')).toMatchObject({
      options: { startApp: true, staysAlive: true },
      flags: [
        { flagName: 'concurrency', alias: 'c' },
        { flagName: 'lane', alias: 'l' },
        { flagName: 'only' },
        { flagName: 'exclude' },
        { flagName: 'defer' },
      ],
    })
  })

  test('gives the class of a command, and null for another package', async () => {
    await expect(getCommand({ commandName: 'outbox:status' })).resolves.toBe(OutboxStatus)
    await expect(getCommand({ commandName: 'queue:work' })).resolves.toBeNull()
  })

  test('ace finds them through `rcFile.commands`', async () => {
    const { ace } = await createConsole()

    await ace.boot()

    await expect(ace.find('outbox:run')).resolves.toBe(OutboxRun)
  })
})

describe('outbox:status', () => {
  test('--json prints the report, without payloads', async () => {
    const { ace, outbox, output } = await createConsole()

    await outbox.record({ ...mail, key: 'a' })
    await outbox.record({ ...report, key: 'b' })

    const command = await ace.exec('outbox:status', ['--json', '--timezone=Europe/Paris'])

    command.assertSucceeded()

    const status = JSON.parse(output())

    expect(status).toMatchObject({
      workerOnline: false,
      totals: { queued: 2, running: 0, failed: 0 },
      failures: [],
    })
    expect(status.kinds.map((kind: { kind: string }) => kind.kind).toSorted()).toStrictEqual([
      'mail.send',
      'report.build',
    ])
    expect(output()).not.toContain('ada@example.com')
  })

  test('prints a table, the total and whether a worker is online', async () => {
    const { ace, outbox, output } = await createConsole()

    await outbox.record({ ...mail, key: 'a' })

    const command = await ace.exec('outbox:status', [])

    command.assertSucceeded()

    expect(output()).toContain('mail.send')
    expect(output()).toContain('Total: 1 due, 0 running')
    expect(output()).toContain('No worker is online')
  })

  test('lists the open failures', async () => {
    const { ace, app, outbox, output } = await createConsole()

    app.container.singleton(Mailer, () => {
      throw new Error('no mailer')
    })

    const { id } = await outbox.record({ ...mail, key: 'broken' })
    const worker = await app.container.make('outbox.worker')

    // Each attempt is due later than the one before.
    for (let day = 0; day < 40; day += 1) {
      vi.useFakeTimers({ now: Date.now() + 86_400_000, toFake: ['Date'] })
      await worker.processDue()
    }

    vi.useRealTimers()

    const command = await ace.exec('outbox:status', [])

    command.assertSucceeded()

    const task = await outbox.getTask(id)

    expect(task?.state).toBe('FAILED')
    expect(output()).toContain('Failed task')
    expect(output()).toContain(id)
  })

  test('refuses an unknown time zone', async () => {
    const { ace } = await createConsole()

    const command = await ace.exec('outbox:status', ['--timezone=Mars/Olympus'])

    command.assertFailed()

    expect(command.error).toMatchObject({ code: 'E_OUTBOX_TIMEZONE' })
  })
})

test('outbox:reclaim takes back the tasks of a dead worker', async () => {
  const context = await createConsole()

  await loseTask(context)

  const command = await context.ace.exec('outbox:reclaim', [])

  command.assertSucceeded()

  expect(context.output()).toContain('Reclaimed 1 task(s)')
  expect(context.adapter.tasks()[0]?.state).toBe('QUEUED')
})

describe('outbox:run', () => {
  const lanes = {
    reports: { kinds: ['report.build'], concurrency: 2 },
    mails: { exclude: ['report.build'] },
  }

  test('runs every kind until the application terminates, then stops the worker', async () => {
    const context = await createConsole()
    const { adapter, app, outbox } = context
    const router = await app.container.make('router')
    const commit = vi.spyOn(router, 'commit')

    await outbox.record({ ...mail, key: 'a' })
    await outbox.record({ ...report, key: 'b' })

    const { command, start } = await runUntil(context, ['-c', '3'], () =>
      adapter.tasks().every((task) => task.state === 'DONE'),
    )

    command.assertSucceeded()

    expect(commit).toHaveBeenCalledOnce()
    expect(start).toMatchObject({ concurrency: 3, lanes: [] })
    expect(Object.keys(start?.kinds ?? {})).toStrictEqual(['mail.send', 'report.build'])
    expect(context.output()).toContain('runs 2 task kind(s)')
    expect(adapter.workers()).toStrictEqual([])
  })

  test('Ctrl+C waits for the running tasks', async () => {
    const context = await createConsole()
    const { promise, resolve } = Promise.withResolvers<string>()

    context.app.container.singleton(
      Mailer,
      () => ({ sent: [], send: async () => promise }) as Mailer,
    )
    await context.outbox.record({ ...mail, key: 'a' })

    const { command } = await runUntil(
      context,
      [],
      () => context.adapter.tasks()[0]?.state === 'RUNNING',
      () => {
        process.emit('SIGINT')
        setTimeout(resolve, 20, 'late')
      },
    )

    command.assertSucceeded()

    expect(context.adapter.tasks()[0]?.state).toBe('DONE')
    expect(process.listenerCount('SIGINT')).toBe(0)
  })

  test('--lane applies the lane of the configuration, and flags replace its values', async () => {
    const context = await createConsole({ lanes })

    const online = async () => {
      await Promise.resolve()

      return context.adapter.workers().length > 0
    }

    const { start } = await runUntil(context, ['--lane=reports', '--concurrency=5'], online)

    expect(start).toMatchObject({ concurrency: 5, lanes: ['reports'] })
    expect(Object.keys(start?.kinds ?? {})).toStrictEqual(['report.build'])
  })

  test('--only, --exclude and --defer pick the kinds', async () => {
    const context = await createConsole()

    const { start } = await runUntil(
      context,
      ['--only=mail.send,report.build', '--defer=reports:report.build'],
      () => context.adapter.workers().length > 0,
    )

    expect(Object.keys(start?.kinds ?? {})).toStrictEqual(['mail.send', 'report.build'])
    expect(start?.deferWhenOnline).toStrictEqual([{ lane: 'reports', kinds: ['report.build'] }])
  })

  test.each([
    { flags: ['--concurrency=0'], code: 'E_OUTBOX_RUN_FLAGS' },
    { flags: ['--concurrency=1.5'], code: 'E_OUTBOX_RUN_FLAGS' },
    { flags: ['--defer=reports'], code: 'E_OUTBOX_RUN_FLAGS' },
    { flags: ['--exclude=mail.send,report.build'], code: 'E_OUTBOX_RUN_FLAGS' },
    { flags: ['--only=mail.nope'], code: 'E_TASK_KIND_UNKNOWN' },
    { flags: ['--exclude=mail.nope'], code: 'E_TASK_KIND_UNKNOWN' },
    { flags: ['--defer=reports:mail.nope'], code: 'E_TASK_KIND_UNKNOWN' },
    { flags: ['--lane=nope'], code: 'E_OUTBOX_LANE_UNKNOWN' },
    { flags: ['--lane=toString'], code: 'E_OUTBOX_LANE_UNKNOWN' },
  ])('refuses $flags', async ({ flags, code }) => {
    const { ace, adapter } = await createConsole({ lanes })

    const command = await ace.exec('outbox:run', flags)

    command.assertFailed()

    expect(command.error).toMatchObject({ code })
    expect(adapter.workers()).toStrictEqual([])
  })

  test('as the main command, ends the application when it cannot start', async () => {
    const { ace, app } = await createConsole()

    ace.errorHandler = { render: async () => {} }
    await ace.handle(['outbox:run', '--lane=nope'])

    expect(ace.exitCode).toBe(1)
    expect(app.isTerminated).toBeTruthy()
  })
})
