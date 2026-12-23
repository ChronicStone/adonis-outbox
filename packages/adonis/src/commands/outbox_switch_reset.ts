import { SwitchCommand } from '../switch_command.js'

export default class OutboxSwitchReset extends SwitchCommand {
  static override commandName = 'outbox:switch:reset'
  static override description = 'Let a switch follow its default again'
  static override help = [
    '  {{ binaryName }} outbox:switch:reset mailer --reason="Incident is over"',
  ]

  override async run(): Promise<void> {
    const status = await this.change('reset')

    this.logger.success(`Reset ${status.key}, which is ${status.default} by default`)
  }
}
