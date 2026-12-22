import { args, BaseCommand } from '@adonisjs/core/ace'
import { stubsRoot } from '../../stubs/main.js'

export default class MakeTask extends BaseCommand {
  static override commandName = 'make:task'
  static override description = 'Create a handler for a new kind of task'
  static override help = [
    'Create the handler of the "mail.send" kind in app/tasks/mail/send.ts:',
    '  {{ binaryName }} make:task mail/send',
  ]

  @args.string({ description: 'Name of the task, such as mail/send' })
  declare name: string

  override async run(): Promise<void> {
    const codemods = await this.createCodemods()

    // `mail.send` names the kind as well as `mail/send` does.
    const path = this.name.replace(/\.ts$/u, '').replaceAll('.', '/')
    const entity = this.app.generators.createEntity(path)

    await codemods.makeUsingStub(stubsRoot, 'make/task/main.stub', { entity })
  }
}
