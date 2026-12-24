import type { MemoryTransaction } from './memory_transaction.js'

export interface MemoryRow {
  id: string
}

/** Rows by id. Reads return copies, so a caller never changes a stored row by accident. */
export class MemoryTable<TRow extends MemoryRow> {
  private readonly rows = new Map<string, TRow>()

  constructor(private readonly name: string) {}

  lockKey(id: string) {
    return `${this.name}:${id}`
  }

  get(id: string, tx?: MemoryTransaction): TRow | null {
    const write = tx?.writes.get(this.lockKey(id))
    // SAFETY: a write is filed under this table's own lock key, and only `put` and `remove` file it.
    const row = write ? (write.row as TRow | null) : this.rows.get(id)

    return row ? structuredClone(row) : null
  }

  /** The matching rows, with what the transaction wrote so far. */
  select(matches: (row: TRow) => boolean, tx?: MemoryTransaction): TRow[] {
    // A transaction writes a few rows: the table is read as it is, and not copied for them.
    const written = new Map<string, TRow | null>()

    for (const write of tx?.writes.values() ?? []) {
      if (write.table === this) {
        // SAFETY: the write belongs to this table, checked above, so `put` gave it one of its rows.
        written.set(write.id, write.row as TRow | null)
      }
    }

    const found: TRow[] = []

    const keep = (row: TRow | null | undefined) => {
      if (row && matches(row)) {
        found.push(structuredClone(row))
      }
    }

    // In the order of the table, then the rows the transaction added, as before.
    for (const [id, row] of this.rows) {
      keep(written.has(id) ? written.get(id) : row)
    }

    for (const [id, row] of written) {
      if (!this.rows.has(id)) {
        keep(row)
      }
    }

    return found
  }

  put(tx: MemoryTransaction, row: TRow) {
    tx.writes.set(this.lockKey(row.id), { table: this, id: row.id, row: structuredClone(row) })
  }

  remove(tx: MemoryTransaction, id: string) {
    tx.writes.set(this.lockKey(id), { table: this, id, row: null })
  }

  /** @internal */
  commit(id: string, row: TRow | null) {
    if (row) {
      this.rows.set(id, row)
    } else {
      this.rows.delete(id)
    }
  }
}
