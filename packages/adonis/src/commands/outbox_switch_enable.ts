import { flags } from '@adonisjs/core/ace'
import { SwitchCommand } from '../switch_command.js'
import { formatDate } from '../switch_report.js'

export default class OutboxSwitchEnable extends SwitchCommand {
  static override commandName = 'outbox:switch:enable'
  static override description = 'Turn a switch on: the tasks it held run'
  static override help = [
    '  {{ binaryName }} outbox:switch:enable mailer --reason="Provider is back"',
  ]

  @flags.string({ description: 'For how long, such as 30m, 2h or 1d. Left out, for good' })
  declare for?: string

  override async run(): Promise<void> {
    const { key, until } = await this.change('enable', this.for)

    this.logger.success(`Enabled ${key}${until ? ` until ${formatDate(until)}` : ''}`)
  }
}
