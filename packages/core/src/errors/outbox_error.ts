/** Base of every error the engine throws on purpose. `status` is the HTTP status it maps to. */
export class OutboxError extends Error {
  readonly code: string
  readonly status: number

  constructor(message: string, options: { code: string; status?: number; cause?: unknown }) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'OutboxError'

    if (new.target !== OutboxError) {
      // An application's own subclass is named after itself, without having to set `name`.
      this.name = new.target.name
    }

    this.code = options.code
    this.status = options.status ?? 500
  }
}
