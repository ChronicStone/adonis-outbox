import vine from '@vinejs/vine'
import { defineTasks, lazyHandler } from 'adonis-outbox'

export const tasks = defineTasks<'mailer'>()({
  'invoice.send': {
    switch: 'mailer',
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
})
