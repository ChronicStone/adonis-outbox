import type { OutboxAdapter } from './adapter.js'
import type { MemoryAdapter } from './memory_adapter.js'
import { MemoryTransaction } from './memory_transaction.js'

type AnyAdapter = OutboxAdapter<any, any, any, any>

/** The transaction of the application is none of the memory's. */
const ownTransaction = (tx: any) => (tx instanceof MemoryTransaction ? tx : undefined)

/**
 * A memory adapter in the place of the one of an application, whose code still opens transactions on
 * its own database. What it records in one is kept at once: the memory never learns how it ended. A
 * `tx` that is no transaction is refused as before.
 */
export const fakeAdapter = (memory: MemoryAdapter<any, any>, replaced: AnyAdapter): AnyAdapter => ({
  ...memory,
  isTransaction: (tx) => tx instanceof MemoryTransaction || (replaced.isTransaction?.(tx) ?? true),
  insertTasks: (input, tx) => memory.insertTasks(input, ownTransaction(tx)),
  releaseTasks: (input, tx) => memory.releaseTasks(input, ownTransaction(tx)),
  notify: (channel, tx, payload) => memory.notify(channel, ownTransaction(tx), payload),
})
