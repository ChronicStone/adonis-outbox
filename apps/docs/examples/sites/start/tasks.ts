import { defineTasks, lazyHandler, unchecked } from 'adonis-outbox'

export const tasks = defineTasks<'mailer' | 'builds'>()({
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
    internal: true,
    serialKey: 'search',
    payload: unchecked<{ siteId: string }>(),
    handler: lazyHandler(() => import('#tasks/search/index_site')),
  },
})
