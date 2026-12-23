import vine from '@vinejs/vine'
import { defineSwitches, defineTasks, taskDone, taskSkip } from 'adonis-outbox/core'
import type { InferOutboxTaskRow } from 'adonis-outbox/drizzle'
import { and, eq, lt } from 'drizzle-orm'
import type { Database, Transaction } from './database.js'
import { orders } from './schema.js'
import type { outboxSchema } from './schema.js'

const MINUTE_MS = 60_000
const ORDER_EXPIRY_MS = 24 * 60 * MINUTE_MS

/** The circuit breakers of the application. Turning one off keeps its tasks queued. */
export const appSwitches = defineSwitches({
  emails: { description: 'Outbound transactional emails' },
})

/** Our own task columns, typed on the task every handler receives. */
type TaskColumns = Pick<InferOutboxTaskRow<typeof outboxSchema>, 'orgId'>

export interface Email {
  to: string
  subject: string
}

export const createTasks = (services: {
  db: Database
  sendEmail: (email: Email) => Promise<void>
}) =>
  defineTasks<typeof appSwitches, Transaction, TaskColumns>(appSwitches)({
    /** Reaches the outside world, so it names the switch that can hold it. */
    'order.confirm': {
      switch: 'emails',
      payload: vine.create({
        orderId: vine.string().uuid(),
        email: vine.string().email(),
      }),
      result: vine.create({ sentTo: vine.string() }),
      handler: async (task, { fence }) => {
        const { email, orderId } = task.payload
        const [order] = await services.db.select().from(orders).where(eq(orders.id, orderId))

        if (!order) {
          return taskSkip('ORDER_NOT_FOUND')
        }

        // Throws when another worker took this task over, so a stalled worker never sends twice.
        await fence()
        await services.sendEmail({
          to: email,
          subject: `Order confirmed for ${task.orgId}: ${(order.totalCents / 100).toFixed(2)} EUR`,
        })

        await fence()
        await services.db.update(orders).set({ status: 'CONFIRMED' }).where(eq(orders.id, orderId))

        return taskDone({ sentTo: email })
      },
    },

    /** Kept alive by its clock: workers arm it, and it is queued again after each run. */
    'orders.sweep': {
      // Internal work: no operator can hold it.
      switch: false,
      clock: { every: 15 * MINUTE_MS },
      result: vine.create({ expired: vine.number() }),
      handler: async () => {
        const expired = await services.db
          .update(orders)
          .set({ status: 'EXPIRED' })
          .where(
            and(
              eq(orders.status, 'PENDING'),
              lt(orders.createdAt, new Date(Date.now() - ORDER_EXPIRY_MS)),
            ),
          )
          .returning({ id: orders.id })

        return taskDone({ expired: expired.length })
      },
    },
  })
