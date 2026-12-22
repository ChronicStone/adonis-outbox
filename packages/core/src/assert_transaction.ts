import { OutboxTransactionRequiredError } from './errors.js'

/**
 * Throws unless this is a transaction, as far as its adapter or store can tell. Types already refuse
 * a database here, but not in JavaScript nor behind an `any`.
 */
export const assertTransaction = <TTx>(
  source: { isTransaction?: (tx: TTx) => boolean },
  tx: TTx | null | undefined,
  alternative?: string,
) => {
  if (tx === undefined || tx === null || source.isTransaction?.(tx) === false) {
    throw new OutboxTransactionRequiredError(alternative)
  }
}
