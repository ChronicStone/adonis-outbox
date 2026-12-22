import { markLazyHandler } from '@adonis-outbox/core'
import type { TaskHandlerLoader } from '@adonis-outbox/core'

/**
 * Loads a handler class typed with `TaskHandlerOf` or `OutboxTaskOf`:
 *
 * ```ts
 * 'mail.send': { internal: true, payload: mail, handler: lazyHandler(() => import('#tasks/send_mail')) }
 * ```
 *
 * Those types read the task registry, and the registry reads the type of its handlers, which
 * TypeScript refuses as circular. This cuts the loop: the class is then checked by its own
 * `implements TaskHandlerOf<'mail.send'>` clause instead of here.
 *
 * It also marks the function as a loader, so `requeue` and `abandon` are found in a build that drops
 * the source of functions.
 */
export const lazyHandler = (
  load: () => Promise<{ default: new (...args: any[]) => any }>,
): TaskHandlerLoader => markLazyHandler(load)
