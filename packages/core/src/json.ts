/** What a payload or a result holds when its kind declares no schema. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- the default for JSONB nobody typed: a kind's schema replaces it.
export type JsonRecord = Record<string, unknown>

/** Whether properties can be read from the value. */
export const isObject = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null

/** Whether the value is stored as a JSON object. */
export const isJsonRecord = (value: unknown): value is JsonRecord =>
  isObject(value) && !Array.isArray(value)
