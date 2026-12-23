import vine from '@vinejs/vine'
import { defineTasks, lazyHandler } from 'adonis-outbox'

export const tasks = defineTasks()({
  'invoice.send': {
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
})
