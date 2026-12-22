import { isDeepStrictEqual } from 'node:util'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { COORDINATION_PAYLOAD_KEYS } from './constants.js'
import { OutboxValidationError, toError } from './errors.js'
import type { OutboxValidationPhase } from './errors.js'
import { isJsonRecord } from './json.js'
import type { JsonRecord } from './json.js'
import type { AnySchema } from './types.js'

const PASS_THROUGH_VENDOR = 'adonis-outbox'

/** Types a payload or a result without checking it at run time. */
export const unchecked = <T>(): StandardSchemaV1<T, T> => ({
  '~standard': {
    version: 1,
    vendor: PASS_THROUGH_VENDOR,
    // SAFETY: the caller chose `T` and asked for no check: that is what `unchecked` is for.
    validate: (value) => ({ value: value as T }),
  },
})

export interface ValidationContext {
  kind: string
  phase: OutboxValidationPhase
}

/** Runs a schema, synchronous or not, and returns its output or throws `OutboxValidationError`. */
export const validateSchema = async <TSchema extends StandardSchemaV1>(
  schema: TSchema,
  value: Parameters<StandardSchemaV1['~standard']['validate']>[0],
  context: ValidationContext,
): Promise<StandardSchemaV1.InferOutput<TSchema>> => {
  const checked = await schema['~standard'].validate(value)

  if (checked.issues) {
    throw new OutboxValidationError({ ...context, issues: checked.issues })
  }

  // SAFETY: without issues, `value` is what this schema outputs, by the Standard Schema contract.
  return checked.value as StandardSchemaV1.InferOutput<TSchema>
}

/**
 * Checks the payload a caller records and returns the object to store.
 *
 * What is stored must be readable later, so the JSON form of the output goes through the schema a
 * second time: a schema that refuses its own output, or changes it again, fails here, for the
 * caller, and not in the worker once the task is committed.
 */
export const validateRecordedPayload = async (input: {
  kind: string
  schema: AnySchema | undefined
  payload: unknown
}): Promise<JsonRecord> => {
  const { kind, schema } = input
  const context = { kind, phase: 'payload' as const }

  const output: unknown = schema
    ? await validateSchema(schema, input.payload, context)
    : input.payload

  const payload = output ?? {}

  if (!isJsonRecord(payload)) {
    throw new OutboxValidationError({
      ...context,
      issues: [{ message: 'A payload must be an object.' }],
    })
  }

  const stored = storedJson(payload, context)

  if (schema && schema['~standard'].vendor !== PASS_THROUGH_VENDOR) {
    let read: unknown

    try {
      read = await readPayload({ kind, schema, payload: jsonCopy(payload), markerKeys: [] })
    } catch (error) {
      if (error instanceof OutboxValidationError) {
        throw new OutboxValidationError({
          ...context,
          issues: error.issues.map((issue) => ({
            ...issue,
            message: `${issue.message} (the schema refuses its own output once stored as JSON)`,
          })),
        })
      }

      throw error
    }

    // A handler would otherwise not read what the caller recorded: `n => n * 100` applies twice.
    if (!isDeepStrictEqual(JSON.parse(storedJson(read ?? {}, context)), JSON.parse(stored))) {
      throw new OutboxValidationError({
        ...context,
        issues: [{ message: 'The schema changes its own output when it reads it back.' }],
      })
    }
  }

  return payload
}

/**
 * Checks a stored payload and returns what the handler reads.
 *
 * The engine's markers are not part of the application's schema, so a strict schema never sees
 * them and one that drops unknown keys does not lose them. A schema that declares a marker itself
 * gets the whole payload when it refuses the bare one.
 */
export const readPayload = async <TSchema extends AnySchema>(input: {
  kind: string
  schema: TSchema | undefined
  payload: JsonRecord
  markerKeys: readonly string[]
}): Promise<StandardSchemaV1.InferOutput<TSchema> | JsonRecord> => {
  const { kind, payload, schema } = input

  if (!schema) {
    return payload
  }

  const context = { kind, phase: 'payload' as const }
  const { bare, markers } = splitMarkers(payload, input.markerKeys)
  const hasMarkers = Object.keys(markers).length > 0

  const attempts: unknown[] = [
    bare,
    ...(hasMarkers ? [payload] : []),
    // A payload left out is stored as {}.
    ...(Object.keys(bare).length === 0 ? [undefined] : []),
  ]

  let failure: unknown

  for (const attempt of attempts) {
    try {
      const output = await validateSchema(schema, attempt, context)

      return isJsonRecord(output) ? { ...output, ...markers } : output
    } catch (error) {
      failure ??= error
    }
  }

  throw failure
}

/** The payload keys the engine hides from schemas. */
export const payloadMarkerKeys = (stickyPayloadKeys: readonly string[]): string[] => [
  ...new Set([...stickyPayloadKeys, ...COORDINATION_PAYLOAD_KEYS]),
]

const splitMarkers = (payload: JsonRecord, markerKeys: readonly string[]) => {
  const entries = Object.entries(payload)

  return {
    bare: Object.fromEntries(entries.filter(([key]) => !markerKeys.includes(key))),
    markers: Object.fromEntries(entries.filter(([key]) => markerKeys.includes(key))),
  }
}

/** A null byte, or half of a surrogate pair, as `JSON.stringify` writes them: `jsonb` refuses both. */
const REFUSED_BY_JSONB = /(?:^|[^\\])(?:\\\\)*\\u(?:0000|d[89a-f][\da-f]{2})/u

/** The JSON text of a value about to be stored. Throws `OutboxValidationError` when it has none. */
export const storedJson = <TValue>(value: TValue, context: ValidationContext): string => {
  const refuse = (message: string) =>
    new OutboxValidationError({ ...context, issues: [{ message }] })

  let json: string | undefined

  try {
    json = JSON.stringify(value)
  } catch (error) {
    throw refuse(`It cannot be stored as JSON: ${toError(error).message}`)
  }

  if (json === undefined) {
    throw refuse('It cannot be stored as JSON.')
  }

  if (REFUSED_BY_JSONB.test(json)) {
    throw refuse('It holds a null byte or half of a surrogate pair, which Postgres cannot store.')
  }

  return json
}

/** The value as Postgres gives it back: a `Date` is a string, a missing value is gone. */
export const jsonCopy = <T>(value: T): T => {
  const stored = JSON.stringify(value)

  // SAFETY: only given JSON values, whose copy has the same type.
  return JSON.parse(stored) as T
}
