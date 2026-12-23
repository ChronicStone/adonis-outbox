import { defineSwitches } from 'adonis-outbox'

export const switches = defineSwitches({
  mailer: { description: 'Every e-mail' },
  crm: { default: 'disabled', description: 'The new CRM sync' },
})
