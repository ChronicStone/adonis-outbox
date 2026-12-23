import { defineTasks, lazyHandler } from 'adonis-outbox'
import { z } from 'zod'

export const tasks = defineTasks()({
  'invoice.send': {
    payload: z.object({ deliveryId: z.uuid() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
})
