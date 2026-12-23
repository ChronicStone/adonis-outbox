import { defineSwitches } from 'adonis-outbox'

export const switches = defineSwitches({
  mailer: { description: 'Every e-mail' },
  builds: { description: 'Site builds' },
})
