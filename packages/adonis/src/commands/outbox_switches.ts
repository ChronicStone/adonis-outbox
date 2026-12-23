import { OutboxSwitches as Switches } from '@adonis-outbox/core'
import type { SwitchSnapshot } from '@adonis-outbox/core'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { formatDate, publicSwitch, switchState } from '../switch_report.js'

/** The first error of a chain is the one of the database, below those of the ORM and of the outbox. */
const rootMessage = (error: Error): string =>
  error.cause instanceof Error ? rootMessage(error.cause) : error.message

export default class OutboxSwitches extends BaseCommand {
  static override commandName = 'outbox:switches'
  static override description = 'Show the switches, and the task kinds each one can hold'
  static override options: CommandOptions = { startApp: true }

  @flags.boolean({ description: 'Print the switches as JSON, without reasons nor actors' })
  declare json?: boolean

  override async run(): Promise<void> {
    const switches = await this.app.container.make(Switches)
    // Lists them as unavailable when their store fails, instead of throwing.
    const { error, statuses } = await switches.resolveSnapshot()

    if (this.json) {
      this.logger.log(JSON.stringify({ switches: statuses.map(publicSwitch) }, null, 2))
    } else {
      this.#print(statuses)
    }

    if (error) {
      this.exitCode = 1
      this.logger.error(
        error.cause instanceof Error ? `${error.message} ${rootMessage(error)}` : error.message,
      )
    }
  }

  #print(statuses: SwitchSnapshot['statuses']) {
    if (statuses.length === 0) {
      this.logger.info(
        'No switch is defined. Declare some with "defineSwitches", then give them to "defineTasks" and to config/outbox.ts',
      )

      return
    }

    const table = this.ui.table()

    table.head(['Switch', 'State', 'Default', 'Until', 'Kinds', 'Source', 'Reason'])

    for (const status of statuses) {
      table.row([
        status.key,
        switchState(status, this.colors),
        status.default,
        formatDate(status.until),
        status.kinds.join(', ') || '-',
        status.source,
        status.reason ?? '-',
      ])
    }

    table.render()
  }
}
