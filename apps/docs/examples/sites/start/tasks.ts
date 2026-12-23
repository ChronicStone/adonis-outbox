import { defineTasks, lazyHandler, unchecked } from 'adonis-outbox'
import { switches } from '#start/switches'

export const tasks = defineTasks(switches)({
  'invoice.send': {
    switch: 'mailer',
    payload: unchecked<{ invoiceId: string }>(),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
  'site.publish': {
    switch: 'builds',
    payload: unchecked<{ siteId: string }>(),
    handler: lazyHandler(() => import('#tasks/site/publish')),
  },
  'search.index': {
    switch: false,
    serialKey: 'search',
    payload: unchecked<{ siteId: string }>(),
    handler: lazyHandler(() => import('#tasks/search/index_site')),
  },
})
