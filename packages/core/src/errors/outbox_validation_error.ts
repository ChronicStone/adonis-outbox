import type { StandardSchemaV1 } from '@standard-schema/spec'
import { isObject } from '../json.js'
import { OutboxError } from './outbox_error.js'

export type OutboxValidationPhase = 'payload' | 'result'

/** The spec asks for an array, but VineJS reports a dotted string. */
type IssuePath = StandardSchemaV1.Issue['path'] | string

const isDotted = (path: IssuePath): path is string => typeof path === 'string'

const issuePath = (path: IssuePath) => {
  if (isDotted(path)) {
    return path
  }

  return Array.isArray(path)
    ? path.map((segment) => String(isObject(segment) ? segment.key : segment)).join('.')
    : ''
}

/** Names the fields that failed, never the values they held. */
const describeIssues = (issues: readonly StandardSchemaV1.Issue[]) =>
  issues
    .map((issue) => {
      const path = issuePath(issue.path)

      return path ? `${path}: ${issue.message}` : issue.message
    })
    .join('; ')

export class OutboxValidationError extends OutboxError {
  readonly kind: string
  readonly phase: OutboxValidationPhase
  readonly issues: readonly StandardSchemaV1.Issue[]

  constructor(input: {
    kind: string
    phase: OutboxValidationPhase
    issues: readonly StandardSchemaV1.Issue[]
  }) {
    super(`The ${input.phase} of ${input.kind} is invalid: ${describeIssues(input.issues)}`, {
      code: 'E_OUTBOX_VALIDATION',
      status: 422,
    })
    this.name = 'OutboxValidationError'
    this.kind = input.kind
    this.phase = input.phase
    this.issues = input.issues
  }
}
