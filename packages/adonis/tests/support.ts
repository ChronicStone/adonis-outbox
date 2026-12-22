import 'reflect-metadata'
import { IgnitorFactory } from '@adonisjs/core/factories'
import type { ApplicationService } from '@adonisjs/core/types'
import { onTestFinished } from 'vite-plus/test'
import type { OutboxConfig } from '../src/types.js'
import outboxConfig from './fixtures/app/config.js'

export const APP_ROOT = new URL('fixtures/', import.meta.url)

type AnyOutboxConfig = OutboxConfig<any, any, any, any, any>

export interface AppOptions {
  /** Merged into the configuration of the fixture. */
  outbox?: Partial<AnyOutboxConfig> | null
  environment?: 'console' | 'web'
  warmup?: boolean
  root?: URL
  preload?: (app: ApplicationService) => Promise<void>
}

/** Boots a real AdonisJS application with the outbox provider, and terminates it with the test. */
export const createApp = async (options: AppOptions = {}): Promise<ApplicationService> => {
  const factory = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      config: {
        outbox: options.outbox === null ? undefined : { ...outboxConfig, ...options.outbox },
      },
      rcFileContents: {
        providers: [() => import('../src/providers/outbox_provider.js')],
        commands: [() => import('../src/commands/main.js')],
      },
    })

  if (options.preload) {
    factory.preload(options.preload)
  }

  const app = factory
    .create(options.root ?? APP_ROOT, { importer: (path) => import(path) })
    .createApp(options.environment ?? 'web')

  if (options.warmup) {
    app.setMode('warmup')
  }

  await app.init()
  await app.boot()
  onTestFinished(async () => app.terminate())

  return app
}

/** Resolves once the check holds. */
export const until = async (check: () => boolean | Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 5000

  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error('Timed out.')
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 5)
    })
  }
}
