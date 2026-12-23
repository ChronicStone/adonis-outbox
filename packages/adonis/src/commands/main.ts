import type { BaseCommand } from '@adonisjs/core/ace'
import type { CommandMetaData } from '@adonisjs/core/types/ace'

type CommandLoader = () => Promise<{ default: typeof BaseCommand }>

const commands = new Map<string, CommandLoader>([
  ['make:task', () => import('./make_task.js')],
  ['outbox:reclaim', () => import('./outbox_reclaim.js')],
  ['outbox:run', () => import('./outbox_run.js')],
  ['outbox:status', () => import('./outbox_status.js')],
  ['outbox:switch:disable', () => import('./outbox_switch_disable.js')],
  ['outbox:switch:enable', () => import('./outbox_switch_enable.js')],
  ['outbox:switch:reset', () => import('./outbox_switch_reset.js')],
  ['outbox:switches', () => import('./outbox_switches.js')],
])

/** The commands Ace lists. Part of its loader contract, with `getCommand`. */
export const getMetaData = async (): Promise<CommandMetaData[]> => {
  const modules = await Promise.all([...commands.values()].map((load) => load()))

  return modules.map(({ default: Command }) => Command.serialize())
}

export const getCommand = async (
  metaData: Pick<CommandMetaData, 'commandName'>,
): Promise<typeof BaseCommand | null> => {
  const module = await commands.get(metaData.commandName)?.()

  return module?.default ?? null
}
