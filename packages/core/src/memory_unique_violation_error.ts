/** What Postgres raises on a duplicate key, as far as `isUniqueViolation` is concerned. */
export class MemoryUniqueViolationError extends Error {
  readonly code = '23505'

  constructor(message: string) {
    super(message)
    this.name = 'MemoryUniqueViolationError'
  }
}
