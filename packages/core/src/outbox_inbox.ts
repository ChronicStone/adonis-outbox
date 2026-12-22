import type { InboxStore } from './adapter.js'
import { assertTransaction } from './assert_transaction.js'
import { resolveOutboxOptions } from './constants.js'
import type { OutboxOptions } from './constants.js'
import { OutboxError } from './errors.js'
import { inboxProcessChannel } from './tracing.js'
import type { InboxProcessMessage } from './tracing.js'

export interface OutboxInboxConfig<TTx = unknown> {
  store: InboxStore<TTx>
  options?: Partial<Pick<OutboxOptions, 'purgeBatchSize'>>
}

export interface InboxProcessInput<TResult> {
  /**
   * Who processes the message, such as `stripe` or `billing.invoice_paid`. Two consumers each process
   * the same message once.
   */
  consumer: string
  /** The id its sender gives the message, the same at every delivery. */
  messageId: string
  now?: Date
  run: () => Promise<TResult> | TResult
}

/** What `run` returned, unless the message had already been processed. */
export type InboxProcessResult<TResult> = { duplicate: false; value: TResult } | { duplicate: true }

const invalidInput = (message: string) =>
  new OutboxError(message, { code: 'E_INBOX_INVALID_INPUT' })

/** A webhook without its id would otherwise make every later one a duplicate. */
const assertMessage = (input: Pick<InboxProcessInput<unknown>, 'consumer' | 'messageId'>) => {
  for (const name of ['consumer', 'messageId'] as const) {
    if ((input[name] ?? '').trim() === '') {
      throw invalidInput(`The inbox needs a \`${name}\` that is not empty.`)
    }
  }
}

const traced = async <TResult>(
  message: InboxProcessMessage,
  process: () => Promise<InboxProcessResult<TResult>>,
) =>
  await inboxProcessChannel.tracePromise(async () => {
    const result = await process()

    message.duplicate = result.duplicate

    return result
  }, message)

/**
 * Processes each message received from outside once, however many times it is delivered: a webhook,
 * or a message of a broker.
 */
export class OutboxInbox<TTx = unknown> {
  private readonly store: InboxStore<TTx>
  private readonly purgeBatchSize: number

  constructor(config: OutboxInboxConfig<TTx>) {
    this.store = config.store
    this.purgeBatchSize = resolveOutboxOptions(config.options).purgeBatchSize
  }

  /**
   * Files the message in the caller's transaction, then calls `run`, or only answers
   * `{ duplicate: true }` when it was already processed. What `run` writes with `tx` commits with the
   * message, so it happens exactly once.
   *
   * A second delivery waits for the transaction of the first one. If `run` throws, let the error
   * leave the transaction: the message is rolled back with the rest, and the next delivery runs it.
   */
  async processInTransaction<TResult>(
    tx: TTx,
    input: InboxProcessInput<TResult>,
  ): Promise<InboxProcessResult<TResult>> {
    assertTransaction(this.store, tx, 'call `process`')
    assertMessage(input)

    const { consumer, messageId, now = new Date() } = input

    return await traced<TResult>({ consumer, messageId, transactional: true }, async () =>
      (await this.store.claim(tx, { consumer, messageId, processedAt: now }))
        ? { duplicate: false, value: await input.run() }
        : { duplicate: true },
    )
  }

  /**
   * The same without a transaction, for work that only has effects outside the database. The message
   * is filed once `run` has succeeded, so `run` happens at least once: again if the process dies
   * before that, and twice if two deliveries arrive together.
   *
   * `processInTransaction` is strictly stronger. Use it whenever the work writes to Postgres, and
   * record a task there for the external part.
   */
  async process<TResult>(input: InboxProcessInput<TResult>): Promise<InboxProcessResult<TResult>> {
    assertMessage(input)

    const { consumer, messageId, now } = input

    return await traced<TResult>({ consumer, messageId, transactional: false }, async () => {
      if (await this.store.has({ consumer, messageId })) {
        return { duplicate: true }
      }

      const value = await input.run()

      await this.store.record({ consumer, messageId, processedAt: now ?? new Date() })

      return { duplicate: false, value }
    })
  }

  /**
   * Deletes the messages processed before this date, batch after batch, and returns how many. One
   * delivered again after that runs again: keep them longer than their sender retries.
   */
  async purge(input: { processedBefore: Date; batchSize?: number }): Promise<number> {
    const { processedBefore, batchSize: limit = this.purgeBatchSize } = input

    // With none to delete at a time, the last batch would never come.
    if (!Number.isInteger(limit) || limit < 1) {
      throw invalidInput(`The inbox cannot be purged by batches of ${limit}.`)
    }

    let purged = 0

    while (true) {
      const batch = await this.store.purge({ processedBefore, limit })

      purged += batch

      if (batch < limit) {
        return purged
      }
    }
  }
}
