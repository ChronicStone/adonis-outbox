import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Codemods } from '@adonisjs/core/ace/codemods'
import Configure from '@adonisjs/core/commands/configure'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { createApp } from './support.js'

/** An empty application on disk, where stubs are really written. */
const createProject = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'adonis-outbox-'))

  onTestFinished(async () => rm(root, { recursive: true }))
  await writeFile(path.join(root, 'package.json'), '{\n  "imports": {}\n}\n')

  const app = await createApp({ environment: 'console', root: pathToFileURL(`${root}/`) })
  const ace = await app.container.make('ace')

  ace.ui.switchMode('raw')

  // `@adonisjs/assembler`, which edits `adonisrc.ts`, is not a dependency of this package.
  const rcFile: string[] = []

  const editor = {
    addProvider: (name: string) => {
      rcFile.push(`provider ${name}`)

      return editor
    },
    addCommand: (name: string) => {
      rcFile.push(`command ${name}`)

      return editor
    },
  }

  vi.spyOn(Codemods.prototype, 'updateRcFile').mockImplementation(async (update: any) => {
    update(editor)
  })
  onTestFinished(() => {
    vi.restoreAllMocks()
  })

  return {
    ace,
    rcFile,
    read: async (file: string) => readFile(path.join(root, file), 'utf-8'),
    files: async () => {
      const entries = await readdir(root, { recursive: true, withFileTypes: true })

      return entries
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name).slice(root.length + 1))
        .toSorted()
    },
  }
}

const PACKAGE = '../src/index.js'

describe('configure', () => {
  test('--driver=drizzle publishes the schema, the config and the tasks', async () => {
    const project = await createProject()
    const command = await project.ace.create(Configure, [PACKAGE, '--driver=drizzle'])

    await command.exec()
    command.assertSucceeded()

    await expect(project.files()).resolves.toStrictEqual([
      'config/outbox.ts',
      'database/outbox_schema.ts',
      'package.json',
      'start/tasks.ts',
    ])
    await expect(project.read('config/outbox.ts')).resolves.toMatchSnapshot('config')
    await expect(project.read('database/outbox_schema.ts')).resolves.toMatchSnapshot('schema')
    await expect(project.read('start/tasks.ts')).resolves.toMatchSnapshot('tasks')
    await expect(project.read('package.json')).resolves.toContain('"#tasks/*": "./app/tasks/*.js"')

    expect(project.rcFile).toStrictEqual([
      'provider adonis-outbox/outbox_provider',
      'command adonis-outbox/commands',
    ])
  })

  test('asks for the driver, and writes a migration for Lucid', async () => {
    const project = await createProject()
    const command = await project.ace.create(Configure, [PACKAGE])

    command.prompt.trap('Select the database library the outbox uses').replyWith('lucid')
    await command.exec()
    command.assertSucceeded()

    const files = await project.files()
    const migration = files.find((file) => file.startsWith('database/')) ?? ''

    expect(migration).toMatch(/^database\/migrations\/\d{13}_create_outbox_tables\.ts$/u)
    await expect(project.read(migration)).resolves.toMatchSnapshot('migration')
    await expect(project.read('config/outbox.ts')).resolves.toMatchSnapshot('config')
  })

  test('refuses another driver, and writes nothing', async () => {
    const project = await createProject()
    const command = await project.ace.create(Configure, [PACKAGE, '--driver=mysql'])

    await command.exec()
    command.assertFailed()
    command.assertLog('[ red(error) ] Invalid driver "mysql". Use one of: drizzle, lucid', 'stderr')

    await expect(project.files()).resolves.toStrictEqual(['package.json'])
  })
})

describe('make:task', () => {
  test.each([
    { name: 'mail/send', file: 'app/tasks/mail/send.ts', kind: 'mail.send', task: 'Send' },
    { name: 'mail.send', file: 'app/tasks/mail/send.ts', kind: 'mail.send', task: 'Send' },
    {
      name: 'SyncUsers.ts',
      file: 'app/tasks/sync_users.ts',
      kind: 'sync_users',
      task: 'SyncUsers',
    },
  ])('$name creates $file', async ({ name, file, kind, task }) => {
    const project = await createProject()
    const command = await project.ace.exec('make:task', [name])

    command.assertSucceeded()

    const contents = await project.read(file)

    expect(contents).toContain(`export default class ${task} implements TaskHandlerOf<'${kind}'>`)
    expect(contents).toContain(`import('#tasks/${file.slice('app/tasks/'.length, -3)}')`)
  })

  test('writes a handler', async () => {
    const project = await createProject()

    await project.ace.exec('make:task', ['mail/send'])

    await expect(project.read('app/tasks/mail/send.ts')).resolves.toMatchSnapshot('handler')
  })
})
