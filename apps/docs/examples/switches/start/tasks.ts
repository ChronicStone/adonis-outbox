import vine from '@vinejs/vine'
import { defineTasks, lazyHandler } from 'adonis-outbox'
import { switches } from '#start/switches'

export const tasks = defineTasks(switches)({
  'invoice.send': {
    switch: 'mailer',
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
  'account.sync': {
    switch: 'crm',
    handler: lazyHandler(() => import('#tasks/account/sync')),
  },
  'rates.refresh': {
    switch: false,
    clock: { every: 15 * 60_000 },
    handler: lazyHandler(() => import('#tasks/rates/refresh')),
  },
})
