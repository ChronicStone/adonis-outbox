import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

export default class OutboxReclaim extends BaseCommand {
  static override commandName = 'outbox:reclaim'
  static override description = 'Take back the tasks whose worker died'
  static override help = [
    'A running worker does this by itself. Use it when none is up, or not to wait for the next pass.',
  ]

  static override options: CommandOptions = { startApp: true }

  override async run(): Promise<void> {
    const worker = await this.app.container.make('outbox.worker')
    const reclaimed = await worker.reclaimExpired()

    this.logger.success(`Reclaimed ${reclaimed} task(s)`)
  }
}
