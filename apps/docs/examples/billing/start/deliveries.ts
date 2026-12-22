import { defineTasks, lazyHandler } from 'adonis-outbox'
import { z } from 'zod'

export const tasks = defineTasks<'mailer'>()({
  'invoice.send': {
    switch: 'mailer',
    payload: z.object({ deliveryId: z.uuid() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
})
