import vine from '@vinejs/vine'
import { defineTasks, lazyHandler } from 'adonis-outbox'
import { z } from 'zod'

const site = z.object({ siteId: z.uuid() })

export const tasks = defineTasks()({
  'invoice.send': {
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    result: z.object({ messageId: z.string() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
  'invoice.remind': {
    clock: { dailyAt: '09:00', timeZone: 'Europe/Paris' },
    handler: lazyHandler(() => import('#tasks/invoice/remind')),
  },
  'receipt.send': {
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    handler: lazyHandler(() => import('#tasks/receipt/send')),
  },
  'account.sync': {
    handler: lazyHandler(() => import('#tasks/account/sync')),
  },
  'site.build': {
    payload: site,
    handler: lazyHandler(() => import('#tasks/site/build')),
  },
  'site.check': {
    payload: site,
    handler: lazyHandler(() => import('#tasks/site/check')),
  },
  'rates.refresh': {
    clock: { every: 15 * 60_000 },
    handler: lazyHandler(() => import('#tasks/rates/refresh')),
  },
  'outbox.purge': {
    clock: { dailyAt: '04:00', timeZone: 'Europe/Paris' },
    handler: lazyHandler(() => import('#tasks/outbox/purge')),
  },
  'inbox.purge': {
    clock: { dailyAt: '03:00', timeZone: 'Europe/Paris' },
    handler: lazyHandler(() => import('#tasks/inbox/purge')),
  },
})
