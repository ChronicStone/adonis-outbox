import { createOutboxSchema } from 'adonis-outbox/drizzle'

export const outboxSchema = createOutboxSchema()

export const {
  tasks,
  taskAttempts,
  taskWorkers,
  inbox,
  switches,
  taskStateEnum,
  taskAttemptOutcomeEnum,
} = outboxSchema
