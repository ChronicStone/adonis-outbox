import { OutboxError } from '@adonis-outbox/core'
import type { InboxStore } from '@adonis-outbox/core'

const refuse = () =>
  Promise.reject(
    new OutboxError(
      'The outbox driver has no inbox. Give `drivers.drizzle` a schema with an `inbox` table, or return an `inboxStore` from `drivers.custom`.',
      { code: 'E_INBOX_NOT_CONFIGURED' },
    ),
  )

/** For a driver without an inbox: the application boots, and only using the inbox fails. */
export const noInboxStore: InboxStore<any> = {
  claim: refuse,
  has: refuse,
  record: refuse,
  purge: refuse,
}
