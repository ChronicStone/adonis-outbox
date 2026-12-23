import { flags } from '@adonisjs/core/ace'
import { SwitchCommand } from '../switch_command.js'
import { formatDate } from '../switch_report.js'

export default class OutboxSwitchDisable extends SwitchCommand {
  static override commandName = 'outbox:switch:disable'
  static override description = 'Turn a switch off: the tasks of its kinds stay queued'
  static override help = [
    'Hold the e-mails for two hours. What already runs is not interrupted:',
    '  {{ binaryName }} outbox:switch:disable mailer --reason="Provider outage" --for=2h',
  ]

  @flags.string({ description: 'For how long, such as 30m, 2h or 1d. Left out, for good' })
  declare for?: string

  override async run(): Promise<void> {
    const { key, kinds, until } = await this.change('disable', this.for)

    this.logger.success(`Disabled ${key}${until ? ` until ${formatDate(until)}` : ''}`)
    this.logger.info(
      kinds.length > 0 ? `Held kinds: ${kinds.join(', ')}` : 'No task kind names this switch',
    )
  }
}
