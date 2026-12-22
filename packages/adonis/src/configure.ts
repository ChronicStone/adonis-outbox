import type Configure from '@adonisjs/core/commands/configure'
import { stubsRoot } from '../stubs/main.js'

const DRIVERS = ['drizzle', 'lucid'] as const

type DriverName = (typeof DRIVERS)[number]

/** The part of the `adonisrc.ts` editor used here. Its own types come with `@adonisjs/assembler`. */
interface RcFileEditor {
  addProvider: (path: string) => RcFileEditor
  addCommand: (path: string) => RcFileEditor
}

const isDriver = (value: string): value is DriverName => DRIVERS.some((name) => name === value)

/** Runs with `node ace add adonis-outbox` and `node ace configure adonis-outbox`. */
export const configure = async (command: Configure): Promise<void> => {
  const flag: string | undefined = command.parsedFlags.driver

  if (flag !== undefined && !isDriver(flag)) {
    command.logger.error(`Invalid driver "${flag}". Use one of: ${DRIVERS.join(', ')}`)
    command.exitCode = 1

    return
  }

  const driver =
    flag ??
    (await command.prompt.choice('Select the database library the outbox uses', [...DRIVERS], {
      hint: 'You can always change it later',
    }))

  const codemods = await command.createCodemods()

  await codemods.makeUsingStub(stubsRoot, 'config/outbox.stub', { driver })
  await codemods.makeUsingStub(stubsRoot, 'start/tasks.stub', {})

  await (driver === 'drizzle'
    ? codemods.makeUsingStub(stubsRoot, 'database/outbox_schema.stub', {})
    : codemods.makeUsingStub(stubsRoot, 'database/migration.stub', {
        migration: { fileName: `${Date.now()}_create_outbox_tables.ts` },
      }))

  // `make:task` writes there. The first releases of AdonisJS v7 cannot add an alias.
  await codemods.addImportAlias?.('#tasks/*', './app/tasks/*.js')
  await codemods.updateRcFile((rcFile: RcFileEditor) => {
    rcFile.addProvider('adonis-outbox/outbox_provider').addCommand('adonis-outbox/commands')
  })
}
