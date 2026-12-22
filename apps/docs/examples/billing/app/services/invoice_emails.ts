import { DELIVERY_STATUSES, DeliveryRunner } from 'adonis-outbox'
import { createDrizzleDeliveryStore } from 'adonis-outbox/drizzle'
import { invoiceEmails } from '#database/invoice_emails'
import { db } from '#services/db'
import { MailRefusedError } from '#services/mail_provider'

export const invoiceEmailDefinition = {
  taskKind: 'invoice.send',
  table: invoiceEmails,
  statuses: DELIVERY_STATUSES,
}

export const invoiceEmailRunner = new DeliveryRunner({
  name: 'invoice.send',
  store: createDrizzleDeliveryStore({ db, definition: invoiceEmailDefinition }),
  mayHaveLeft: (error) => !(error instanceof MailRefusedError),
})
