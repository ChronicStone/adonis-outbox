import type { JsonRecord } from './json.js'
import type { TaskRecordInput, TaskRecordKey } from './types.js'

const RECORD_KEYS: Record<TaskRecordKey, true> = {
  kind: true,
  key: true,
  createdBy: true,
  payload: true,
  runAt: true,
  subject: true,
  serialKey: true,
  causedBy: true,
}

/** The application's own columns of a record input. */
export const recordExtra = (input: TaskRecordInput): JsonRecord =>
  Object.fromEntries(Object.entries(input).filter(([key]) => !Object.hasOwn(RECORD_KEYS, key)))

/** Names a piece of work: two records with the same identity are one task. */
export const recordIdentity = (work: { kind: string; key: string }) =>
  JSON.stringify([work.kind, work.key])

/** Keeps a column the later record leaves empty. */
const coalesceExtra = (previous: TaskRecordInput, next: TaskRecordInput) => {
  const earlier = recordExtra(previous)
  const later = recordExtra(next)

  return Object.fromEntries(
    Object.entries({ ...earlier, ...later }).map(([key, value]) => [
      key,
      value ?? earlier[key] ?? null,
    ]),
  )
}

/**
 * Merges the records of one batch that name the same work, because one statement cannot update a
 * row twice. The latest record wins, runs at the earliest of their times, and keeps the author, the
 * subject and the application columns it leaves empty.
 */
export const distinctTaskRecords = <TInput extends TaskRecordInput>(
  inputs: readonly TInput[],
  options: {
    now?: Date
    /** The application columns of the merged record. */
    mergeExtra?: (previous: TInput, next: TInput) => object
  } = {},
): TInput[] => {
  const now = options.now ?? new Date()
  const mergeExtra = options.mergeExtra ?? coalesceExtra
  const records = new Map<string, TInput>()

  for (const input of inputs) {
    const identity = recordIdentity(input)
    const previous = records.get(identity)

    if (!previous) {
      records.set(identity, input)
      continue
    }

    const before = previous.runAt ?? now
    const runAt = input.runAt ?? now

    records.set(identity, {
      ...input,
      ...mergeExtra(previous, input),
      createdBy: input.createdBy ?? previous.createdBy,
      subject: input.subject ?? previous.subject,
      runAt: before < runAt ? before : runAt,
    })
  }

  return [...records.values()]
}
