import type { SwitchStatus } from '@adonis-outbox/core'
import type { BaseCommand } from '@adonisjs/core/ace'

/** A switch without why and by whom it was changed, which may hold personal data. */
export const publicSwitch = (status: SwitchStatus) => ({
  key: status.key,
  state: status.state,
  enabled: status.enabled,
  default: status.default,
  overridden: status.overridden,
  until: status.until,
  kinds: status.kinds,
  source: status.source,
  writable: status.writable,
})

/** The state in green when the switch lets its tasks run, else in red. */
export const switchState = ({ state }: SwitchStatus, colors: BaseCommand['colors']): string =>
  state === 'enabled' ? colors.green(state) : colors.red(state)

export const formatDate = (date: Date | null): string => date?.toISOString() ?? '-'
