import {
  defineTasks,
  DELIVERY_UNCERTAIN,
  DeliveryRunner,
  deliveryTaskOutcome,
  OutboxService,
  taskDone,
} from '@adonis-outbox/core'
import type { DeliveryMessage, DeliveryRunnerConfig } from '@adonis-outbox/core'
import { asc, eq, sql } from 'drizzle-orm'
import { integer, jsonb, pgEnum, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { describe, expect, test, vi } from 'vite-plus/test'
import { createDrizzleDeliveryStore, createOutboxSchema, untaskedDelivery } from '../src/index.js'
import type { DrizzleDeliveryDefinitionLike } from '../src/index.js'
import { deferred, HOUR_MS, MINUTE_MS, pause, useDatabase, useOutbox } from './support.js'
import type { TestTx } from './support.js'

const by = { createdBy: 'test' }
const timestamptz = () => timestamp({ withTimezone: true })

/** One message in one row, with the fewest columns, and a `status` that means something else. */
const LETTER_STATUSES = {
  PLANNED: 'planned',
  PROCESSING: 'processing',
  SENT: 'sent',
  FAILED: 'failed',
} as const

const letterStatus = pgEnum('letter_status', LETTER_STATUSES)

const letters = pgTable('letter', {
  id: text().primaryKey(),
  status: text().notNull().default('OPEN'),
  deliveryStatus: letterStatus('delivery').notNull().default('planned'),
  /** Whom a letter with several messages reached. */
  reached: jsonb().$type<string[]>().notNull().default([]),
  attemptCount: integer().notNull().default(0),
  claimToken: text(),
  claimedAt: timestamptz(),
  claimExpiresAt: timestamptz(),
  lastError: text(),
  sentAt: timestamptz(),
  updatedAt: timestamptz().notNull().defaultNow(),
})

/** One message for each person, planned ahead. */
const SURVEY_STATUSES = {
  PLANNED: 'PLANNED',
  PROCESSING: 'PROCESSING',
  SENT: 'SENT',
  FAILED: 'FAILED',
  SKIPPED: 'SKIPPED',
} as const

const PERSON_STATUSES = {
  PENDING: 'waiting',
  PROCESSING: 'sending',
  SENT: 'reached',
  FAILED: 'failed',
  SKIPPED: 'left out',
} as const

const surveys = pgTable('survey', {
  id: text().primaryKey(),
  status: text().notNull().default('PLANNED'),
  attemptCount: integer().notNull().default(0),
  claimToken: text(),
  claimedAt: timestamp({ mode: 'string' }),
  // Neither dates nor offsets: the store reads them as the times they are.
  claimExpiresAt: timestamp({ mode: 'string' }),
  plannedAt: timestamp({ withTimezone: true, mode: 'string' }),
  lastError: text(),
  sentAt: timestamptz(),
  skippedAt: timestamptz(),
  updatedAt: timestamptz().notNull().defaultNow(),
})

const people = pgTable('survey_person', {
  id: text().primaryKey(),
  deliveryId: text()
    .notNull()
    .references(() => surveys.id),
  status: text().notNull().default('waiting'),
  attemptCount: integer().notNull().default(0),
  lastError: text(),
  sentAt: timestamptz(),
  updatedAt: timestamptz().notNull().defaultNow(),
})

const schema = createOutboxSchema()

const database = useDatabase({
  schema,
  setup: `
    create type letter_status as enum ('planned', 'processing', 'sent', 'failed');
    create table letter (
      id text primary key, status text not null default 'OPEN',
      delivery letter_status not null default 'planned', reached jsonb not null default '[]',
      "attemptCount" int not null default 0,
      "claimToken" text, "claimedAt" timestamptz, "claimExpiresAt" timestamptz, "lastError" text,
      "sentAt" timestamptz, "updatedAt" timestamptz not null default now()
    );
    create table survey (
      id text primary key, status text not null default 'PLANNED',
      "attemptCount" int not null default 0, "claimToken" text, "claimedAt" timestamp,
      "claimExpiresAt" timestamp, "plannedAt" timestamptz, "lastError" text, "sentAt" timestamptz,
      "skippedAt" timestamptz, "updatedAt" timestamptz not null default now()
    );
    create table survey_person (
      id text primary key, "deliveryId" text not null references survey (id),
      status text not null default 'waiting', "attemptCount" int not null default 0,
      "lastError" text, "sentAt" timestamptz, "updatedAt" timestamptz not null default now()
    );`,
  tables: ['letter', 'survey', 'survey_person'],
})

const { adapter, attempts, only, outbox } = useOutbox(database, { schema })
const { db } = database

const letterDefinition = { taskKind: 'letter', table: letters, statuses: LETTER_STATUSES }

const surveyDefinition = {
  taskKind: 'survey',
  table: surveys,
  statuses: SURVEY_STATUSES,
  recipients: { table: people, statuses: PERSON_STATUSES },
}

const letterStore = createDrizzleDeliveryStore({ db, definition: letterDefinition })
const surveyStore = createDrizzleDeliveryStore({ db, definition: surveyDefinition })

interface Receipt {
  id: string
}

type Send = (id: string) => Promise<Receipt | null>

type Config = Partial<DeliveryRunnerConfig<TestTx, Receipt>>

class RefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RefusedError'
  }
}

const accept: Send = async (id) => ({ id })

const refuse: Send = async () => {
  throw new RefusedError('mailbox full')
}

const vanish: Send = async () => {
  throw new Error('socket hang up')
}

const message = (id: string, send: Send): DeliveryMessage<TestTx, Receipt> => ({
  recipientId: id,
  recipient: `${id}@example.test`,
  prepare: async () => ({ send: () => send(id) }),
})

const runnerOver = (store: DeliveryRunnerConfig<TestTx, Receipt>['store'], config: Config = {}) =>
  new DeliveryRunner<TestTx, Receipt>({
    store,
    mayHaveLeft: (error) => !(error instanceof RefusedError),
    ...config,
  })

const letter = async () => {
  const [row] = await db.select().from(letters)

  return row
}

const survey = async () => {
  const [row] = await db.select().from(surveys)

  return row
}

const statuses = async () => {
  const rows = await db.select().from(people).orderBy(asc(people.id))

  return Object.fromEntries(rows.map((person) => [person.id, person.status]))
}

const ago = (ms: number) => new Date(Date.now() - ms)

describe('one message in one row', () => {
  const runner = runnerOver(letterStore)

  const run = (send: Send, over = runner) =>
    over.run({ id: 'l', plan: async () => ({ messages: [message('only', send)] }) })

  test('is sent once, under the names its table uses', async () => {
    await db.insert(letters).values({ id: 'l' })

    const during: unknown[] = []

    await expect(
      run(async (id) => {
        during.push(await letter())

        return accept(id)
      }),
    ).resolves.toStrictEqual({
      claimed: true,
      sent: 1,
      failed: 0,
      skipped: 0,
      uncertain: 0,
      remaining: 0,
    })
    expect(during).toMatchObject([
      {
        deliveryStatus: 'processing',
        attemptCount: 1,
        claimToken: expect.any(String),
        claimExpiresAt: expect.any(Date),
        // Marked before the answer comes: if this process dies now, nobody sends it again.
        lastError: DELIVERY_UNCERTAIN,
      },
    ])
    await expect(letter()).resolves.toMatchObject({
      status: 'OPEN',
      deliveryStatus: 'sent',
      attemptCount: 1,
      claimToken: null,
      claimedAt: null,
      claimExpiresAt: null,
      lastError: null,
      sentAt: expect.any(Date),
    })
    await expect(run(accept)).resolves.toStrictEqual({
      claimed: false,
      uncertain: false,
      waitUntil: null,
    })
    await expect(
      runner.run({ id: 'nobody', plan: async () => ({ messages: [] }) }),
    ).resolves.toMatchObject({ claimed: false })
  })

  test('is tried again when it certainly never left', async () => {
    await db.insert(letters).values({ id: 'l' })

    await expect(run(refuse)).resolves.toMatchObject({ claimed: true, failed: 1, uncertain: 0 })
    await expect(letter()).resolves.toMatchObject({ deliveryStatus: 'failed', attemptCount: 1 })
    await expect(run(accept)).resolves.toMatchObject({ sent: 1 })
    await expect(letter()).resolves.toMatchObject({ deliveryStatus: 'sent', attemptCount: 2 })
  })

  test('is never sent again once its answer was lost', async () => {
    await db.insert(letters).values({ id: 'l' })

    const send = vi.fn<Send>(vanish)

    await expect(run(send)).resolves.toMatchObject({ uncertain: 1, sent: 0 })
    await expect(run(send)).resolves.toMatchObject({ claimed: false, uncertain: true })
    await expect(run(send)).resolves.toMatchObject({ claimed: false, uncertain: true })
    expect(send).toHaveBeenCalledOnce()
    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'failed',
      lastError: DELIVERY_UNCERTAIN,
    })
  })

  test('is never sent again by itself after its process died while sending', async () => {
    await db.insert(letters).values({
      id: 'l',
      deliveryStatus: 'processing',
      attemptCount: 1,
      claimToken: 'dead',
      claimExpiresAt: ago(1000),
      lastError: DELIVERY_UNCERTAIN,
    })

    const send = vi.fn<Send>(accept)

    await expect(run(send)).resolves.toStrictEqual({
      claimed: false,
      uncertain: true,
      waitUntil: null,
    })
    expect(send).not.toHaveBeenCalled()

    // Only an operator's reset sends it again.
    await letterStore.transaction((tx) => runner.reset({ id: 'l', tx }))

    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'planned',
      attemptCount: 0,
      lastError: null,
      claimToken: null,
    })
    await expect(run(send)).resolves.toMatchObject({ sent: 1 })
  })

  test('is sent by one of two runs at the same time', async () => {
    await db.insert(letters).values({ id: 'l' })

    const sending = deferred()
    const release = deferred()

    const send = vi.fn<Send>(async (id) => {
      sending.resolve()
      await release.promise

      return accept(id)
    })

    const first = run(send)

    await sending.promise

    const second = await run(send)

    expect(second).toMatchObject({ claimed: false, waitUntil: expect.any(Date) })

    release.resolve()

    await expect(first).resolves.toMatchObject({ sent: 1 })
    expect(send).toHaveBeenCalledOnce()
  })

  test('is left to the run that took it over', async () => {
    await db.insert(letters).values({ id: 'l' })

    await run(async (id) => {
      await db.update(letters).set({ claimToken: 'thief' })

      return accept(id)
    })

    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'processing',
      claimToken: 'thief',
    })
  })

  test('is over in the transaction that marks it sent', async () => {
    await db.insert(letters).values({ id: 'l' })

    let transactions = 0

    // The process dies once the claim and the sent mark are committed.
    const dying = runnerOver({
      ...letterStore,
      transaction: async (work) => {
        transactions += 1

        if (transactions > 2) {
          throw new Error('killed')
        }

        return await letterStore.transaction(work)
      },
    })

    const send = vi.fn<Send>(accept)

    await expect(run(send, dying)).rejects.toThrow('killed')
    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'sent',
      claimToken: null,
      claimExpiresAt: null,
      lastError: null,
      sentAt: expect.any(Date),
    })
    await expect(run(send)).resolves.toMatchObject({ claimed: false, uncertain: false })
    expect(send).toHaveBeenCalledOnce()
  })

  test('writes what the message changes with the sent mark, or not at all', async () => {
    await db.insert(letters).values({ id: 'l' })

    const sent = await runner.run({
      id: 'l',
      plan: async () => ({
        messages: [
          {
            recipient: 'a',
            prepare: async () => ({
              send: () => accept('a'),
              sent: async (tx) => {
                await tx.update(letters).set({ status: 'ANSWERED' }).where(eq(letters.id, 'l'))

                throw new Error('the record cannot be written')
              },
            }),
          },
        ],
      }),
    })

    expect(sent).toMatchObject({ uncertain: 1 })
    await expect(letter()).resolves.toMatchObject({ status: 'OPEN', lastError: DELIVERY_UNCERTAIN })
  })

  test('is not skipped by a table without that status, but refused', async () => {
    await db.insert(letters).values({ id: 'l' })
    await runner.run({ id: 'l', plan: async () => ({ skipped: 1, reason: 'left the company' }) })

    expect(letterStore.canSkip).toBeFalsy()
    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'failed',
      lastError: 'left the company',
    })
  })
})

describe('several messages in one row', () => {
  const runner = runnerOver(letterStore, { sequentialMessages: true })

  const run = (send: Send) =>
    runner.run({
      id: 'l',
      plan: async () => {
        const row = await letter()

        return {
          messages: ['a', 'b', 'c']
            .values()
            .filter((id) => !row?.reached.includes(id))
            .map((id) => ({
              recipient: id,
              prepare: async () => ({
                send: () => send(id),
                sent: (tx: TestTx) =>
                  tx
                    .update(letters)
                    .set({ reached: sql`${letters.reached} || ${JSON.stringify([id])}::jsonb` })
                    .where(eq(letters.id, 'l')),
              }),
            }))
            .toArray(),
        }
      },
    })

  test('are refused unless the runner is told they file their own progress', async () => {
    await db.insert(letters).values({ id: 'l' })

    const send = vi.fn<Send>(accept)

    await expect(
      runnerOver(letterStore).run({
        id: 'l',
        plan: async () => ({ messages: [message('a', send), message('b', send)] }),
      }),
    ).rejects.toMatchObject({ code: 'E_DELIVERY_INVALID_PLAN' })
    expect(send).not.toHaveBeenCalled()
  })

  test('leave one at a time, each filed before the next', async () => {
    await db.insert(letters).values({ id: 'l' })

    const during: unknown[] = []

    await expect(
      run(async (id) => {
        const row = await letter()

        during.push([id, row?.reached, row?.deliveryStatus, row?.lastError])

        return accept(id)
      }),
    ).resolves.toMatchObject({ sent: 3, failed: 0, uncertain: 0, remaining: 0 })
    expect(during).toStrictEqual([
      ['a', [], 'processing', DELIVERY_UNCERTAIN],
      ['b', ['a'], 'processing', DELIVERY_UNCERTAIN],
      ['c', ['a', 'b'], 'processing', DELIVERY_UNCERTAIN],
    ])
    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'sent',
      reached: ['a', 'b', 'c'],
      attemptCount: 1,
      claimToken: null,
      lastError: null,
      sentAt: expect.any(Date),
    })
  })

  test('are tried again only for whoever was refused', async () => {
    await db.insert(letters).values({ id: 'l' })

    await expect(run((id) => (id === 'b' ? refuse(id) : accept(id)))).resolves.toMatchObject({
      sent: 2,
      failed: 1,
    })
    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'failed',
      reached: ['a', 'c'],
      sentAt: null,
    })

    const send = vi.fn<Send>(accept)

    await expect(run(send)).resolves.toMatchObject({ sent: 1, failed: 0 })
    expect(send.mock.calls).toStrictEqual([['b']])
    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'sent',
      reached: ['a', 'c', 'b'],
    })
  })

  test('wait for an operator once one is uncertain, whatever came after it', async () => {
    await db.insert(letters).values({ id: 'l' })

    await expect(run((id) => (id === 'a' ? vanish(id) : accept(id)))).resolves.toMatchObject({
      sent: 2,
      uncertain: 1,
    })
    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'failed',
      reached: ['b', 'c'],
      lastError: DELIVERY_UNCERTAIN,
      sentAt: null,
    })

    const send = vi.fn<Send>(accept)

    await expect(run(send)).resolves.toMatchObject({ claimed: false, uncertain: true })
    expect(send).not.toHaveBeenCalled()

    await letterStore.transaction((tx) => runner.reset({ id: 'l', tx }))

    await expect(run(send)).resolves.toMatchObject({ sent: 1 })
    expect(send.mock.calls).toStrictEqual([['a']])
    await expect(letter()).resolves.toMatchObject({ deliveryStatus: 'sent', lastError: null })
  })

  test('file nothing more once another run took the delivery over', async () => {
    await db.insert(letters).values({ id: 'l' })

    const send = vi.fn<Send>(async (id) => {
      if (id === 'b') {
        await db.update(letters).set({ claimToken: 'thief', lastError: null })
      }

      return accept(id)
    })

    await expect(run(send)).resolves.toMatchObject({ sent: 1, uncertain: 1, remaining: 1 })
    expect(send.mock.calls).toStrictEqual([['a'], ['b']])
    await expect(letter()).resolves.toMatchObject({
      deliveryStatus: 'processing',
      claimToken: 'thief',
      reached: ['a'],
      lastError: null,
    })
  })
})

const planSurvey = async (
  ids: readonly string[],
  values: Partial<typeof surveys.$inferInsert> = {},
) => {
  await db.insert(surveys).values({ id: 's', plannedAt: ago(MINUTE_MS).toISOString(), ...values })
  await db.insert(people).values(ids.map((id) => ({ id, deliveryId: 's' })))
}

const planned = (values: Partial<typeof surveys.$inferInsert> = {}) =>
  planSurvey(['c', 'a', 'b'], values)

/** A plan in which nobody qualifies anymore. */
const nobody = async (ids: string[]) => ({
  messages: ids.map((id) => ({ recipientId: id, recipient: id, prepare: async () => null })),
})

const surveyRunner = runnerOver(surveyStore)

const resetSurvey = () => adapter.transaction((tx) => surveyRunner.reset({ id: 's', tx }))

/** Marks `a` reached for the run `mine`, unless `input` says otherwise. */
const markReached = (input: { id?: string; deliveryId?: string; claimToken?: string }) =>
  surveyStore.updateRecipient({
    id: 'a',
    deliveryId: 's',
    claimToken: 'mine',
    excludeUncertain: true,
    patch: { status: 'SENT', updatedAt: new Date() },
    ...input,
  })

describe('one message for each person', () => {
  const runner = runnerOver(surveyStore)

  const run = (send: Send, over = runner) =>
    over.run({ id: 's', plan: async (ids) => ({ messages: ids.map((id) => message(id, send)) }) })

  test('reaches everyone, then is over', async () => {
    await planned()

    await expect(run(accept)).resolves.toMatchObject({ sent: 3 })
    await expect(statuses()).resolves.toStrictEqual({ a: 'reached', b: 'reached', c: 'reached' })
    await expect(survey()).resolves.toMatchObject({ status: 'SENT', sentAt: expect.any(Date) })
  })

  test('tries again whom it did not reach, never whom it did or may have', async () => {
    await planned()

    const answers = new Map([
      ['a', accept],
      ['b', refuse],
      ['c', vanish],
    ])

    await expect(run((id) => (answers.get(id) ?? accept)(id))).resolves.toMatchObject({
      sent: 1,
      failed: 1,
      uncertain: 1,
    })
    await expect(statuses()).resolves.toStrictEqual({ a: 'reached', b: 'failed', c: 'failed' })
    await expect(survey()).resolves.toMatchObject({
      status: 'FAILED',
      lastError: DELIVERY_UNCERTAIN,
    })

    const send = vi.fn<Send>(accept)

    await expect(run(send)).resolves.toMatchObject({ sent: 1, failed: 0, uncertain: 1 })
    expect(send.mock.calls).toStrictEqual([['b']])
    await expect(statuses()).resolves.toStrictEqual({ a: 'reached', b: 'reached', c: 'failed' })
  })

  test('files as uncertain whoever was being reached when the process died', async () => {
    await planned({
      status: 'PROCESSING',
      claimToken: 'dead',
      claimExpiresAt: ago(1000).toISOString(),
    })
    await db
      .update(people)
      .set({ status: 'sending', lastError: DELIVERY_UNCERTAIN })
      .where(eq(people.id, 'b'))

    const send = vi.fn<Send>(accept)

    await expect(run(send)).resolves.toMatchObject({ sent: 2, uncertain: 1 })
    expect(send.mock.calls.flat().toSorted()).toStrictEqual(['a', 'c'])
    await expect(statuses()).resolves.toStrictEqual({ a: 'reached', b: 'failed', c: 'reached' })
  })

  test('waits for its time, and for the run that holds it', async () => {
    const later = new Date(Date.now() + HOUR_MS)

    await planned({ plannedAt: later.toISOString() })

    await expect(run(accept)).resolves.toMatchObject({ claimed: false, waitUntil: later })

    await db.update(surveys).set({
      plannedAt: ago(1).toISOString(),
      status: 'PROCESSING',
      claimToken: 'other',
      claimExpiresAt: later.toISOString(),
    })

    await expect(run(accept)).resolves.toMatchObject({ claimed: false, waitUntil: later })

    await db.update(surveys).set({ plannedAt: null, status: 'PLANNED', claimExpiresAt: null })

    await expect(run(accept)).resolves.toMatchObject({ claimed: false, waitUntil: null })
  })

  test('is skipped as a whole when its plan says so', async () => {
    await planned()
    await runner.run({ id: 's', plan: async () => ({ skipped: 3 }) })

    await expect(survey()).resolves.toMatchObject({
      status: 'SKIPPED',
      skippedAt: expect.any(Date),
      sentAt: null,
    })
    await expect(statuses()).resolves.toStrictEqual({ a: 'left out', b: 'left out', c: 'left out' })
  })

  test('keeps the uncertain for an operator when its plan skips everyone', async () => {
    await planned()
    await run((id) => (id === 'a' ? vanish : refuse)(id))

    await expect(
      runner.run({ id: 's', plan: async () => ({ skipped: 2 }) }),
    ).resolves.toMatchObject({ skipped: 2, uncertain: 1 })
    await expect(survey()).resolves.toMatchObject({
      status: 'FAILED',
      lastError: DELIVERY_UNCERTAIN,
    })
    await expect(statuses()).resolves.toStrictEqual({ a: 'failed', b: 'left out', c: 'left out' })
  })

  test('changes a person only for the run that holds the delivery', async () => {
    await planned({ claimToken: 'mine' })
    await db.insert(surveys).values({ id: 'other', claimToken: 'mine' })
    await db.update(people).set({ lastError: DELIVERY_UNCERTAIN }).where(eq(people.id, 'b'))

    await expect(markReached({ claimToken: 'thief' })).resolves.toBeFalsy()
    await expect(markReached({ deliveryId: 'other' })).resolves.toBeFalsy()
    await expect(markReached({ id: 'b' })).resolves.toBeFalsy()
    await expect(statuses()).resolves.toStrictEqual({ a: 'waiting', b: 'waiting', c: 'waiting' })
    await expect(markReached({})).resolves.toBeTruthy()
    await expect(statuses()).resolves.toMatchObject({ a: 'reached' })
  })

  test('loses to the run that is taking the delivery over', async () => {
    await planned({ claimToken: 'mine' })

    const { late } = await surveyStore.transaction(async (tx) => {
      await surveyStore.lockDelivery(tx, { id: 's' })

      // Starts while the takeover is not committed yet, and has to wait for it.
      const pending = surveyStore.updateRecipient({
        id: 'a',
        deliveryId: 's',
        claimToken: 'mine',
        patch: { status: 'SENT', updatedAt: new Date() },
      })

      await pause(50)
      await surveyStore.updateDelivery(
        { id: 's', patch: { claimToken: 'thief', updatedAt: new Date() } },
        tx,
      )

      return { late: pending }
    })

    await expect(late).resolves.toBeFalsy()
    await expect(statuses()).resolves.toMatchObject({ a: 'waiting' })
  })

  test('is skipped when none of its people qualify anymore', async () => {
    await planned()

    await expect(runner.run({ id: 's', plan: nobody })).resolves.toMatchObject({ skipped: 3 })
    await expect(survey()).resolves.toMatchObject({ status: 'SKIPPED' })
  })

  test('stops on a status its definition leaves out', async () => {
    await planned({ status: 'ARCHIVED' })

    await expect(run(accept)).rejects.toThrow('A delivery has the status ARCHIVED')
    await expect(survey()).resolves.toMatchObject({ status: 'ARCHIVED', attemptCount: 0 })
  })
})

test('a store without recipients says so', async () => {
  await letterStore.transaction(async (tx) => {
    await expect(async () =>
      letterStore.findRecipients(tx, { deliveryId: 'l', statuses: ['SENT'] }),
    ).rejects.toThrow('This delivery keeps no row for its recipients.')
  })
})

describe('a delivery run by a task', () => {
  const runner = runnerOver(surveyStore)

  const setup = (send: Send) =>
    outbox(
      defineTasks<never, TestTx>()({
        survey: {
          internal: true,
          handler: {
            run: async (task, { signal }) =>
              deliveryTaskOutcome(
                await runner.run({
                  id: task.key,
                  signal,
                  plan: async (ids) => ({ messages: ids.map((id) => message(id, send)) }),
                }),
              ),
            requeue: async (task, tx) => {
              await runner.reset({ id: task.key, tx })
            },
          },
        },
      }),
    )

  test('is retried by the ladder, fails for good when uncertain, and is reset by a requeue', async () => {
    await planSurvey(['a', 'b'])

    const answers = new Map<string, Send[]>([
      ['a', [accept]],
      ['b', [refuse, vanish, accept]],
    ])

    const { service, worker } = setup(async (id) => {
      const send = answers.get(id)?.shift() ?? refuse

      return await send(id)
    })

    const { id } = await service.record({ ...by, kind: 'survey', key: 's' })

    await worker.processDue()

    await expect(only()).resolves.toMatchObject({ state: 'QUEUED', code: 'DELIVERY_FAILED' })

    await worker.processDue({ now: new Date(Date.now() + HOUR_MS) })

    // The answer about `b` was lost, so no retry may touch it.
    await expect(only()).resolves.toMatchObject({ state: 'FAILED', code: DELIVERY_UNCERTAIN })

    await service.requeue({ taskId: id, reason: 'b did not get it' })

    await expect(statuses()).resolves.toStrictEqual({ a: 'reached', b: 'waiting' })
    await expect(survey()).resolves.toMatchObject({
      status: 'PLANNED',
      attemptCount: 0,
      lastError: null,
    })

    await worker.processDue()

    await expect(only()).resolves.toMatchObject({ state: 'DONE', result: { sent: 1, skipped: 0 } })
    await expect(statuses()).resolves.toStrictEqual({ a: 'reached', b: 'reached' })
    await expect(attempts()).resolves.toHaveLength(4)
  })

  test('is not reset when the requeue fails', async () => {
    await planSurvey(['a', 'b'])

    const { service, worker } = setup(vanish)
    const { id } = await service.record({ ...by, kind: 'survey', key: 's' })

    await worker.processDue()
    await service.record({ ...by, kind: 'survey', key: 's' })

    const before = await survey()

    await expect(service.requeue({ taskId: id, reason: 'again' })).rejects.toThrow(
      'Another live task already runs this work.',
    )
    await expect(survey()).resolves.toStrictEqual(before)
    await expect(statuses()).resolves.toStrictEqual({ a: 'failed', b: 'failed' })
  })

  test('leaves alone what was sent, and what is being sent', async () => {
    await planSurvey(['a', 'b'])

    const lease = new Date(Date.now() + MINUTE_MS).toISOString()

    for (const row of [
      { status: 'SENT', claimExpiresAt: null },
      { status: 'SKIPPED', claimExpiresAt: null },
      { status: 'PROCESSING', claimExpiresAt: lease },
    ]) {
      await db.update(surveys).set({ ...row, attemptCount: 1 })

      const before = await survey()

      await resetSurvey()

      await expect(survey()).resolves.toStrictEqual(before)
    }

    await db.update(surveys).set({ claimExpiresAt: ago(1).toISOString() })
    await resetSurvey()

    await expect(survey()).resolves.toMatchObject({ status: 'PLANNED', attemptCount: 0 })
  })

  test('fails for good when a dead worker left its messages in flight', async () => {
    await planSurvey(['a', 'b'])

    const hanging = deferred()
    const release = deferred()

    const { createWorker, service, worker } = setup(async (id) => {
      hanging.resolve()
      await release.promise

      return await accept(id)
    })

    await service.record({ ...by, kind: 'survey', key: 's' })

    const dead = worker.processDue()

    await hanging.promise
    // Its claim, then its lease, end while it hangs.
    await db.update(surveys).set({ claimExpiresAt: ago(1).toISOString() })

    const later = new Date(Date.now() + HOUR_MS)

    await expect(createWorker().reclaimExpired({ now: later })).resolves.toBe(1)

    await createWorker().processDue({ now: later })

    await expect(only()).resolves.toMatchObject({ state: 'FAILED', code: DELIVERY_UNCERTAIN })

    release.resolve()
    await dead

    await expect(only()).resolves.toMatchObject({ state: 'FAILED', code: DELIVERY_UNCERTAIN })
  })
})

test('finds the deliveries whose task was lost, by the table and by the plan', async () => {
  const plannedAt = ago(1000).toISOString()

  await db.insert(surveys).values([
    { id: 'lost', plannedAt },
    { id: 'in flight', plannedAt, status: 'PROCESSING' },
    { id: 'recorded', plannedAt },
    { id: 'failed', plannedAt, status: 'FAILED' },
    { id: 'sent', plannedAt, status: 'SENT' },
    { id: 'draft', plannedAt: null },
  ])
  await db.insert(letters).values([{ id: 'lost' }, { id: 'sent', deliveryStatus: 'sent' }])
  await db.insert(schema.tasks).values([{ ...by, kind: 'survey', key: 'recorded' }])

  const { tasks } = schema

  const lostSurveys = await db
    .select({ id: surveys.id })
    .from(surveys)
    .where(untaskedDelivery({ tasks, definition: surveyDefinition }))
    .orderBy(surveys.id)

  const lostLetters = await db
    .select({ id: letters.id })
    .from(letters)
    .where(untaskedDelivery({ tasks, definition: letterDefinition }))

  expect(lostSurveys).toStrictEqual([{ id: 'in flight' }, { id: 'lost' }])
  expect(lostLetters).toStrictEqual([{ id: 'lost' }])
})

/** An outbox that makes its delivery stores from their definitions, as the driver does. */
const buildingOutbox = () =>
  new OutboxService({
    registry: defineTasks()({ letter: { internal: true, handler: async () => taskDone() } }),
    adapter,
    createDeliveryStore: (definition: DrizzleDeliveryDefinitionLike) =>
      createDrizzleDeliveryStore({
        db,
        // SAFETY: the same tables, without their Drizzle types.
        definition: definition as typeof letterDefinition,
      }),
    delivery: { mayHaveLeft: (error) => !(error instanceof RefusedError) },
  })

describe('an outbox that builds its delivery stores', () => {
  test('sends the deliveries of a definition, for one person or for each', async () => {
    await db.insert(letters).values({ id: 'l' })
    await db.insert(surveys).values({ id: 's', plannedAt: ago(1000).toISOString() })
    await db.insert(people).values([
      { id: 'a', deliveryId: 's' },
      { id: 'b', deliveryId: 's' },
    ])

    const made = buildingOutbox()

    await made
      .createDeliveryRunner({ definition: letterDefinition })
      .run({ id: 'l', plan: async () => ({ messages: [message('only', accept)] }) })
    await made.createDeliveryRunner({ definition: surveyDefinition }).run({
      id: 's',
      plan: async (ids) => ({
        messages: ids.map((id) => message(id, id === 'a' ? accept : refuse)),
      }),
    })

    await expect(letter()).resolves.toMatchObject({ deliveryStatus: 'sent' })
    // Refused, not uncertain: the outbox says which errors come before anything leaves.
    await expect(statuses()).resolves.toStrictEqual({ a: 'reached', b: 'failed' })
    await expect(survey()).resolves.toMatchObject({ status: 'FAILED' })

    const [refused] = await db.select().from(people).where(eq(people.id, 'b'))

    expect(refused?.lastError).not.toBe(DELIVERY_UNCERTAIN)
  })

  test('is faked in a transaction of this database, and still refuses the database', async () => {
    const made = buildingOutbox()
    const fake = made.fake()
    const record = { ...by, kind: 'letter', key: 'l' } as const

    await db.transaction((tx) => made.recordIn(tx, record))

    expect(fake.tasks()).toMatchObject([{ kind: 'letter', key: 'l', state: 'QUEUED' }])
    await expect(db.$count(schema.tasks)).resolves.toBe(0)
    await expect(made.recordIn(db as any, record)).rejects.toMatchObject({
      code: 'E_OUTBOX_TRANSACTION_REQUIRED',
    })

    made.restore()
    await db.transaction((tx) => made.recordIn(tx, record))

    await expect(db.$count(schema.tasks)).resolves.toBe(1)
  })
})
