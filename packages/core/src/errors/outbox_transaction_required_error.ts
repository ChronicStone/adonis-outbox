import { OutboxError } from './outbox_error.js'

export class OutboxTransactionRequiredError extends OutboxError {
  /** `alternative` is what to do when there is no transaction to join. */
  constructor(alternative = 'call `recordStandalone`') {
    super(
      `This is not a transaction, so nothing here would commit with your data. Pass the \`tx\` your database gives to its transaction callback, or ${alternative}.`,
      { code: 'E_OUTBOX_TRANSACTION_REQUIRED', status: 500 },
    )
    this.name = 'OutboxTransactionRequiredError'
  }
}
