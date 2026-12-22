import { existsSync } from 'node:fs'
import path from 'node:path'
import * as core from '@adonis-outbox/core'
import * as drizzle from '@adonis-outbox/drizzle'
import * as lucid from '@adonis-outbox/lucid'
import { describe, expect, test } from 'vite-plus/test'
import packageJson from '../package.json' with { type: 'json' }
import * as coreEntry from '../src/core.js'
import * as drizzleEntry from '../src/drizzle.js'
import * as index from '../src/index.js'
import * as lucidEntry from '../src/lucid.js'
import config from '../vite.config.js'
import { createApp } from './support.js'

const COMMANDS = ['make_task', 'outbox_reclaim', 'outbox_run', 'outbox_status']

describe('package.json', () => {
  test('every subpath export is built', () => {
    const { pack } = config as { pack: { entry: Record<string, string> } }

    const built = Object.values(packageJson.exports).flatMap(({ import: file }) =>
      file.includes('*') ? COMMANDS.map((name) => file.replace('*', name)) : [file],
    )

    const entries = Object.keys(pack.entry).map((name) => `./build/${name}.js`)

    expect(new Set(entries)).toStrictEqual(new Set([...built, './build/stubs/main.js']))
    expect(
      Object.values(pack.entry).filter(
        (file) => !existsSync(path.resolve(import.meta.dirname, '..', file)),
      ),
    ).toStrictEqual([])
  })
})

describe('the private packages', () => {
  test('are contained in the build, not installed', () => {
    const names = Object.keys({ ...packageJson.dependencies, ...packageJson.peerDependencies })

    expect(names.filter((name) => name.startsWith('@adonis-outbox/'))).toStrictEqual([])
  })
})

describe('entry points', () => {
  test('the index has the core APIs and the AdonisJS ones', () => {
    expect(index).toMatchObject(core)
    expect(Object.keys(index)).toStrictEqual(
      expect.arrayContaining([
        'defineTask',
        'defineTasks',
        'unchecked',
        'taskDone',
        'taskAgain',
        'taskRetry',
        'taskWait',
        'taskSkip',
        'taskFail',
        'TASK_STATES',
        'TASK_ATTEMPT_OUTCOMES',
        'OutboxError',
        'DeliveryRunner',
        'OutboxService',
        'OutboxWorker',
        'OutboxFence',
        'OutboxOverview',
        'OutboxInbox',
        'defineConfig',
        'drivers',
        'configure',
        'lazyHandler',
        'stubsRoot',
      ]),
    )
    expect(existsSync(path.join(index.stubsRoot, 'config/outbox.stub'))).toBeTruthy()
  })

  test('the packages are re-exported whole', () => {
    expect({ ...coreEntry }).toStrictEqual({ ...core })
    expect({ ...drizzleEntry }).toStrictEqual({ ...drizzle })
    expect({ ...lucidEntry }).toStrictEqual({ ...lucid })
  })
})

test('service gives the singletons of the container', async () => {
  const app = await createApp()
  const services = await import('../src/service.js')

  await expect(app.container.make('outbox')).resolves.toBe(services.default)

  expect(services.outbox).toBe(services.default)
  await expect(app.container.make('outbox.worker')).resolves.toBe(services.outboxWorker)
  await expect(app.container.make('outbox.fence')).resolves.toBe(services.outboxFence)
  await expect(app.container.make('outbox.overview')).resolves.toBe(services.outboxOverview)
  await expect(app.container.make('outbox.inbox')).resolves.toBe(services.outboxInbox)
})
