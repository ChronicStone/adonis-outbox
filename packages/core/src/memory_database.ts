import { MemoryTransaction } from './memory_transaction.js'

/**
 * A database in memory with what the engine relies on Postgres for: transactions whose writes stay
 * hidden until they commit, and row locks that are waited for or skipped.
 *
 * Share one between `createMemoryAdapter` and `createMemoryDeliveryStore` so a delivery is reset in
 * the transaction that requeues its task.
 */
export class MemoryDatabase {
  private readonly owners = new Map<string, MemoryTransaction>()

  async transaction<T>(run: (tx: MemoryTransaction) => T | Promise<T>): Promise<T> {
    const tx = new MemoryTransaction(this)

    try {
      const result = await run(tx)

      for (const { table, id, row } of tx.writes.values()) {
        table.commit(id, row)
      }

      for (const effect of tx.afterCommit) {
        effect()
      }

      return result
    } finally {
      for (const lock of tx.locks) {
        this.owners.delete(lock)
      }

      tx.end()
    }
  }

  /** Runs in the given transaction, or in one of its own. */
  async within<T>(
    tx: MemoryTransaction | undefined,
    run: (tx: MemoryTransaction) => T | Promise<T>,
  ): Promise<T> {
    return await (tx ? run(tx) : this.transaction(run))
  }

  /** Takes a lock, waiting for the transaction that holds it. */
  async lock(tx: MemoryTransaction, key: string): Promise<void> {
    while (!this.tryLock(tx, key)) {
      await this.owners.get(key)?.ended
    }
  }

  /** Takes a lock unless another transaction holds it, as `SKIP LOCKED` does. */
  tryLock(tx: MemoryTransaction, key: string): boolean {
    // It would keep the lock for ever: only its own database frees what it holds.
    if (tx.database !== this) {
      throw new Error(
        'This transaction belongs to another MemoryDatabase. Give the same `database` to the memory adapter and the memory delivery store.',
      )
    }

    const owner = this.owners.get(key)

    if (owner && owner !== tx) {
      return false
    }

    this.owners.set(key, tx)
    tx.locks.add(key)

    return true
  }
}
