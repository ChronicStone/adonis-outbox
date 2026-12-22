import type { MemoryDatabase } from './memory_database.js'
import type { MemoryRow, MemoryTable } from './memory_table.js'

interface MemoryWrite {
  table: MemoryTable<any>
  id: string
  /** Null once deleted. */
  row: MemoryRow | null
}

/**
 * One transaction of a `MemoryDatabase`. Pass it around like the transaction of any ORM; only the
 * adapter and the store look inside.
 */
export class MemoryTransaction {
  /** @internal */
  readonly writes = new Map<string, MemoryWrite>()
  /** @internal */
  readonly locks = new Set<string>()
  /** @internal */
  readonly afterCommit: (() => void)[] = []
  /**
   * Settles once the transaction ended, whichever way.
   *
   * @internal
   */
  readonly ended: Promise<void>
  /** @internal */
  readonly end: () => void

  /** @internal */
  constructor(readonly database: MemoryDatabase) {
    const { promise, resolve }: PromiseWithResolvers<void> = Promise.withResolvers()

    this.ended = promise
    this.end = resolve
  }
}
