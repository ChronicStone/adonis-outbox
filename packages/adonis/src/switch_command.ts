import { OutboxError, OutboxSwitches } from '@adonis-outbox/core'
import type { SwitchChangeAction, SwitchStatus } from '@adonis-outbox/core'
import { args, BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

/** Largest unit first, each at most once: `1d`, `2h`, `1h30m`. */
const DURATION =
  /^(?:(?<days>\d+)d)?(?:(?<hours>\d+)h)?(?:(?<minutes>\d+)m)?(?:(?<seconds>\d+)s)?$/u

const UNITS_MS = { days: 86_400_000, hours: 3_600_000, minutes: 60_000, seconds: 1000 }

const invalidFlag = (message: string) =>
  new OutboxError(message, { code: 'E_SWITCH_INVALID_INPUT', status: 422 })

/** The date that ends `30m`, `2h` or `1h30m` from now. */
const parseDuration = (value: string, now: Date): Date => {
  const amounts = DURATION.exec(value.trim().toLowerCase())?.groups ?? {}

  const duration = Object.entries(UNITS_MS).reduce(
    (total, [unit, size]) => total + Number(amounts[unit] ?? 0) * size,
    0,
  )

  const until = new Date(now.getTime() + duration)

  // Written so that a date too far to exist is refused too.
  if (!(until.getTime() > now.getTime())) {
    throw invalidFlag(`--for expects a duration such as 90s, 30m, 2h, 1h30m or 1d, not "${value}".`)
  }

  return until
}

/** What the commands that change a switch have in common. */
export abstract class SwitchCommand extends BaseCommand {
  static override options: CommandOptions = { startApp: true }

  @args.string({ description: 'Key of the switch, as "defineSwitches" names it' })
  declare key: string

  @flags.string({ description: 'Why it is changed. Required, and kept with the switch' })
  declare reason?: string

  @flags.string({ description: 'Who changes it, kept with the switch' })
  declare actor?: string

  protected async change(
    action: SwitchChangeAction,
    duration?: string,
  ): Promise<SwitchStatus<string>> {
    const { key } = this
    const reason = this.reason?.trim()

    if (!reason) {
      throw invalidFlag('Say why the switch is changed, with --reason="...".')
    }

    const until = duration === undefined ? null : parseDuration(duration, new Date())
    const switches = await this.app.container.make(OutboxSwitches)

    await assertChangeable(switches, key)

    const input = { reason, actorId: this.actor?.trim() || null }

    return action === 'reset'
      ? await switches.reset(key, input)
      : await switches[action](key, { ...input, until })
  }
}

/** Throws unless a change made in this process reaches the workers. */
const assertChangeable = async (switches: OutboxSwitches, key: string) => {
  if (!Object.hasOwn(switches.definitions, key)) {
    const known = Object.keys(switches.definitions).join(', ') || 'none'

    throw new OutboxError(`No switch is defined as "${key}". Switches: ${known}.`, {
      code: 'E_SWITCH_UNKNOWN',
      status: 404,
    })
  }

  // Never throws, so a switch that cannot be read can still be changed.
  const { statuses } = await switches.resolveSnapshot({ keys: [key] })
  const source = statuses[0]?.source

  if (!switches.writable) {
    throw new OutboxError(
      `The switches are read-only: config/outbox.ts keeps them in "${source}". Change them there, or use \`switches.database()\`.`,
      { code: 'E_SWITCH_READ_ONLY', status: 405 },
    )
  }

  if (source === 'memory') {
    throw new OutboxError(
      'config/outbox.ts keeps the switches in the memory of each process, so a change made by this command would not reach any worker. Use `switches.database()`.',
      { code: 'E_SWITCH_PROCESS_LOCAL', status: 405 },
    )
  }
}
