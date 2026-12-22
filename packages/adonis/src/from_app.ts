import type { ApplicationService } from '@adonisjs/core/types'
import type { FromApp } from './types.js'

type Factory<TValue> = (app: ApplicationService) => TValue | Promise<TValue>

const isFactory = <TValue extends object | undefined>(
  value: FromApp<TValue>,
): value is Factory<TValue> => typeof value === 'function'

/** The value itself, or what the function given in its place builds. */
export const fromApp = async <TValue extends object | undefined>(
  app: ApplicationService,
  value: FromApp<TValue>,
): Promise<TValue> => {
  const resolved = await (isFactory(value) ? value(app) : value)

  return resolved
}
