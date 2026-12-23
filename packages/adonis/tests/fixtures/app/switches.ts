import { defineSwitches } from '../../../src/switches.js'

export const switches = defineSwitches({
  mailer: { description: 'Every e-mail' },
  crm: { default: 'disabled' },
})
