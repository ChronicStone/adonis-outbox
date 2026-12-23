import { randomUUID } from 'node:crypto'
import {
  DELIVERY_UNCERTAIN,
  DeliveryRunner,
  deliveryTaskOutcome,
  defineTasks,
  OutboxService,
  taskDone,
} from '@adonis-outbox/core'
import type { DeliveryMessage, DeliveryRunInput } from '@adonis-outbox/core'
import knex from 'knex'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { createLucidDeliveryStore } from '../src/index.js'
import type {
  DeliveryRecipientTable,
  DeliveryTable,
  LucidDeliveryDefinition,
} from '../src/index.js'
import { defined, FakeLucidDatabase, HOUR_MS, testOutbox, until, VARIANTS } from './support.js'

class RefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RefusedError'
  }
}

interface Receipt {
  id: string
}

type Message = DeliveryMessage<any, Receipt>

type Send = (recipient: string) => Promise<Receipt | null>

const accept: Send = async (id) => ({ id })

const refuse: Send = async () => {
  throw new RefusedError('mailbox full')
}

const vanish: Send = async () => {
  throw new Error('socket hang up')
}

/** The same deliveries as two applications would keep them. */
const TABLES = {
  snake_case: {
    ddl: `create table ??.webhook (
        id uuid primary key, status text not null default 'PLANNED',
        attempt_count integer not null default 0, claim_token uuid, claimed_at timestamptz,
        claim_expires_at timestamptz, last_error text, sent_at timestamptz,
        skipped_at timestamptz, planned_at timestamptz default now() - interval '1 hour', updated_at timestamptz
      )`,
    peopleDdl: `create table ??.webhook_person (
        id bigint generated always as identity primary key, delivery_id uuid not null,
        status text not null default 'PENDING', attempt_count integer not null default 0,
        last_error text, sent_at timestamptz, updated_at timestamptz, address text not null
      )`,
    deliveries: {
      table: 'webhook',
      columns: { plannedAt: 'planned_at', skippedAt: 'skipped_at' },
    },
    people: { table: 'webhook_person' },
    status: 'status',
    attempts: 'attempt_count',
    error: 'last_error',
    deliveryId: 'delivery_id',
    names: { PLANNED: 'PLANNED', SENT: 'SENT', FAILED: 'FAILED', PROCESSING: 'PROCESSING' },
  },
  camelCase: {
    ddl: `create table ??.webhook (
        id uuid primary key, "deliveryState" text not null default 'todo',
        tries integer not null default 0, "claimToken" text, "claimedAt" timestamptz,
        "claimExpiresAt" timestamptz, "lastError" text, "sentAt" timestamptz,
        "updatedAt" timestamptz
      )`,
    peopleDdl: `create table ??.webhook_person (
        id bigint generated always as identity primary key, "webhookId" uuid not null,
        "status" text not null default 'todo', "attemptCount" integer not null default 0,
        "lastError" text, "sentAt" timestamptz, "updatedAt" timestamptz, address text not null
      )`,
    deliveries: {
      table: 'webhook',
      columns: { status: 'deliveryState', attemptCount: 'tries' },
      statuses: {
        PLANNED: 'todo',
        PROCESSING: 'doing',
        SENT: 'done',
        FAILED: 'broken',
        SKIPPED: null,
      },
    },
    people: {
      table: 'webhook_person',
      columns: { deliveryId: 'webhookId' },
      statuses: { PENDING: 'todo', PROCESSING: 'doing', SENT: 'done', FAILED: 'broken' },
    },
    status: 'deliveryState',
    attempts: 'tries',
    error: 'lastError',
    deliveryId: 'webhookId',
    names: { PLANNED: 'todo', SENT: 'done', FAILED: 'broken', PROCESSING: 'doing' },
  },
}

describe.each(VARIANTS)('$name', (variant) => {
  const outbox = testOutbox(variant)
  const { db, schemaName } = outbox
  const client = variant.client(db)
  const { columnNaming } = variant
  const tables = TABLES[columnNaming]
  const deliveries: DeliveryTable = { ...tables.deliveries, schemaName }
  const people: DeliveryRecipientTable = { ...tables.people, schemaName }

  /** A delivery that is one message, or that keeps a row for each of `addresses`. */
  const delivery = async (addresses?: string[]) => {
    const id = randomUUID()

    const store = createLucidDeliveryStore({
      db: client,
      deliveries,
      columnNaming,
      ...(addresses && { recipients: people }),
    })

    const runner = new DeliveryRunner<any, Receipt>({
      store,
      mayHaveLeft: (error) => !(error instanceof RefusedError),
      telemetry: { log: () => {} },
    })

    await db.raw('insert into ??.webhook (id) values (?)', [schemaName, id])

    for (const address of addresses ?? []) {
      await db.raw('insert into ??.webhook_person (??, address) values (?, ?)', [
        schemaName,
        tables.deliveryId,
        id,
        address,
      ])
    }

    const row = async () => {
      const { rows } = await db.raw('select * from ??.webhook where id = ?', [schemaName, id])

      return rows[0]
    }

    const personRows = async (): Promise<any[]> => {
      const { rows } = await db.raw('select * from ??.webhook_person where ?? = ? order by id', [
        schemaName,
        tables.deliveryId,
        id,
      ])

      return rows
    }

    const send = (how: Send): Pick<DeliveryRunInput<any, Receipt>, 'plan'> => ({
      plan: async (recipientIds) => {
        const rows = await personRows()

        const targets = addresses
          ? rows.filter((person) => recipientIds.includes(String(person.id)))
          : [{ address: 'only' }]

        return {
          messages: targets.map((person): Message => ({
            recipientId: person.id && String(person.id),
            recipient: person.address,
            prepare: async () => ({ send: () => how(person.address) }),
          })),
        }
      },
    })

    return {
      id,
      store,
      runner,
      row,
      send,
      run: (how: Send) => runner.run({ id, ...send(how) }),
      reset: () => store.transaction((tx) => runner.reset({ id, tx })),
      state: async () => {
        const found = await row()

        return [found[tables.status], found[tables.attempts], found[tables.error]]
      },
      people: async () => {
        const rows = await personRows()

        return Object.fromEntries(rows.map((person) => [person.address, person.status]))
      },
    }
  }

  beforeAll(async () => {
    await outbox.open()
    await db.raw(tables.ddl, [schemaName])
    await db.raw(tables.peopleDdl, [schemaName])
  })

  afterAll(outbox.close)

  describe('a single message', () => {
    it('is sent once, and marked in flight before it leaves', async () => {
      const { run, state, store } = await delivery()
      const inFlight: unknown[] = []

      const send = vi.fn<Send>(async (id) => {
        inFlight.push(await state())

        return { id }
      })

      expect(store.hasRecipients).toBeFalsy()
      expect(store.canSkip).toBe(columnNaming === 'snake_case')
      expect(await run(send)).toMatchObject({ claimed: true, sent: 1, uncertain: 0 })
      expect(inFlight).toStrictEqual([[tables.names.PROCESSING, 1, DELIVERY_UNCERTAIN]])
      expect(await state()).toStrictEqual([tables.names.SENT, 1, null])
      expect(await run(send)).toStrictEqual({ claimed: false, uncertain: false, waitUntil: null })
      expect(send).toHaveBeenCalledOnce()
    })

    it('goes to one of two runs that start together', async () => {
      const { run } = await delivery()
      const send = vi.fn<Send>(accept)
      const runs = await Promise.all([run(send), run(send), run(send)])

      expect(runs.filter((each) => each.claimed)).toHaveLength(1)
      expect(send).toHaveBeenCalledOnce()
    })

    it('is retried when it was refused before leaving', async () => {
      const { run, state } = await delivery()

      expect(deliveryTaskOutcome(await run(refuse))).toMatchObject({ type: 'RETRY' })
      expect(await state()).toStrictEqual([
        tables.names.FAILED,
        1,
        '1 recipient delivery failure(s).',
      ])
      expect(await run(accept)).toMatchObject({ sent: 1 })
      expect(await state()).toStrictEqual([tables.names.SENT, 2, null])
    })

    it('is never sent again by itself once uncertain, only after an operator resets it', async () => {
      const { reset, run, state } = await delivery()
      const send = vi.fn<Send>(accept)

      expect(deliveryTaskOutcome(await run(vanish))).toMatchObject({
        type: 'FAIL',
        code: DELIVERY_UNCERTAIN,
      })
      expect(await run(send)).toMatchObject({ claimed: false, uncertain: true })
      expect(send).not.toHaveBeenCalled()

      await reset()

      expect(await state()).toStrictEqual([tables.names.PLANNED, 0, null])
      expect(await run(send)).toMatchObject({ sent: 1 })

      await reset()

      expect(await state()).toStrictEqual([tables.names.SENT, 1, null])
    })

    it('belongs to the claim that holds it', async () => {
      const { id, store } = await delivery()
      const claimToken = randomUUID()
      const updatedAt = new Date()

      await store.updateDelivery({ id, patch: { claimToken, updatedAt } })

      const lock = (token?: string) =>
        store.transaction((tx) => store.lockDelivery(tx, { id, claimToken: token }))

      expect(await lock(claimToken)).toMatchObject({ status: 'PLANNED', claimExpiresAt: null })
      expect(await lock(randomUUID())).toBeNull()
      expect(
        await store.updateDelivery({ id, claimToken: randomUUID(), patch: { updatedAt } }),
      ).toBeFalsy()
      expect(await store.updateDelivery({ id: randomUUID(), patch: { updatedAt } })).toBeFalsy()
    })
  })

  it('sends several messages in turn, and closes after the last', async () => {
    const { id, reset, state, store } = await delivery()
    const reached: string[] = []
    const during: unknown[] = []

    const runner = new DeliveryRunner<any, Receipt>({
      store,
      sequentialMessages: true,
      telemetry: { log: () => {} },
    })

    const run = (how: Send) =>
      runner.run({
        id,
        plan: async () => ({
          messages: ['a', 'b']
            .values()
            .filter((address) => !reached.includes(address))
            .map((address) => ({
              recipient: address,
              prepare: async () => ({
                send: async () => {
                  during.push([address, ...(await state())])

                  return await how(address)
                },
                sent: async () => {
                  reached.push(address)
                },
              }),
            }))
            .toArray(),
        }),
      })

    expect(
      await run((address) => (address === 'a' ? vanish(address) : accept(address))),
    ).toMatchObject({ sent: 1, uncertain: 1 })
    expect(during).toStrictEqual([
      ['a', tables.names.PROCESSING, 1, DELIVERY_UNCERTAIN],
      ['b', tables.names.PROCESSING, 1, DELIVERY_UNCERTAIN],
    ])
    expect(await state()).toStrictEqual([tables.names.FAILED, 1, DELIVERY_UNCERTAIN])

    await reset()

    expect(await run(accept)).toMatchObject({ sent: 1, uncertain: 0 })
    expect(reached).toStrictEqual(['b', 'a'])
    expect(await state()).toStrictEqual([tables.names.SENT, 1, null])
  })

  it.runIf(columnNaming === 'snake_case')('waits for its planned time', async () => {
    const { id, run } = await delivery()
    const plannedAt = new Date(Date.now() + HOUR_MS)

    const plan = (at: Date | null) =>
      db.raw('update ??.webhook set planned_at = ? where id = ?', [schemaName, at, id])

    await plan(null)

    expect(await run(accept)).toStrictEqual({ claimed: false, uncertain: false, waitUntil: null })

    await plan(plannedAt)

    expect(await run(accept)).toMatchObject({ claimed: false, waitUntil: plannedAt })
  })

  it.runIf(columnNaming === 'camelCase')('is always due without a planned time', async () => {
    const { id, store } = await delivery()
    const locked = await store.transaction((tx) => store.lockDelivery(tx, { id }))

    expect(locked).toStrictEqual({
      status: 'PLANNED',
      claimExpiresAt: null,
      lastError: null,
      plannedAt: undefined,
    })
  })

  it('skips a delivery the way its table can say it', async () => {
    const { id, row, runner } = await delivery()

    await runner.run({ id, plan: async () => ({ skipped: 1, reason: 'UNSUBSCRIBED' }) })

    const skipped = await row()

    expect(skipped.skipped_at instanceof Date).toBe(columnNaming === 'snake_case')
    expect(skipped).toMatchObject(
      columnNaming === 'snake_case'
        ? { status: 'SKIPPED', last_error: 'UNSUBSCRIBED' }
        : { deliveryState: 'broken', lastError: 'UNSUBSCRIBED' },
    )
  })

  it('is over in the transaction that marks it sent', async () => {
    const { id, run, send, state, store } = await delivery()
    let transactions = 0

    // The process dies once the claim and the sent mark are committed.
    const dying = new DeliveryRunner<any, Receipt>({
      store: {
        ...store,
        transaction: async (work) => {
          transactions += 1

          if (transactions > 2) {
            throw new Error('killed')
          }

          return await store.transaction(work)
        },
      },
    })

    const once = vi.fn<Send>(accept)

    await expect(dying.run({ id, ...send(once) })).rejects.toThrow('killed')

    expect(await state()).toStrictEqual([tables.names.SENT, 1, null])
    expect(await run(once)).toMatchObject({ claimed: false, uncertain: false })
    expect(once).toHaveBeenCalledOnce()
  })

  describe('one message for each person', () => {
    it('keeps the uncertain for an operator when its plan skips everyone', async () => {
      const { id, people: statuses, run, runner, state } = await delivery(['refused', 'uncertain'])

      await run((address) => (address === 'refused' ? refuse : vanish)(address))

      expect(await runner.run({ id, plan: async () => ({ skipped: 1 }) })).toMatchObject({
        skipped: 1,
        uncertain: 1,
      })
      expect(await state()).toStrictEqual([tables.names.FAILED, 2, DELIVERY_UNCERTAIN])
      expect(await statuses()).toStrictEqual({
        refused: 'SKIPPED',
        uncertain: tables.names.FAILED,
      })
    })

    it('changes a person only for the run that holds the delivery', async () => {
      const { id, people: statuses, store } = await delivery(['a', 'b'])
      const { id: other, store: otherStore } = await delivery([])
      const claimToken = randomUUID()
      const updatedAt = new Date()

      await store.updateDelivery({ id, patch: { claimToken, updatedAt } })
      await otherStore.updateDelivery({ id: other, patch: { claimToken, updatedAt } })

      const [a, b] = await store.transaction((tx) =>
        store.findRecipients(tx, { deliveryId: id, statuses: ['PENDING'] }),
      )

      const mark = (input: { id?: string; deliveryId?: string; claimToken?: string }) =>
        store.updateRecipient({
          id: defined(a).id,
          deliveryId: id,
          claimToken,
          excludeUncertain: true,
          patch: { status: 'SENT', updatedAt },
          ...input,
        })

      await store.updateRecipient({
        id: defined(b).id,
        deliveryId: id,
        claimToken,
        patch: { lastError: DELIVERY_UNCERTAIN, updatedAt },
      })

      expect(await mark({ claimToken: randomUUID() })).toBeFalsy()
      expect(await mark({ deliveryId: other })).toBeFalsy()
      expect(await mark({ id: defined(b).id })).toBeFalsy()
      expect(await mark({})).toBeTruthy()
      expect(await statuses()).toMatchObject({ a: tables.names.SENT })
      expect(await statuses()).not.toMatchObject({ b: tables.names.SENT })
    })

    it('loses to the run that is taking the delivery over', async () => {
      const { id, people: statuses, store } = await delivery(['a'])
      const claimToken = randomUUID()
      const updatedAt = new Date()

      await store.updateDelivery({ id, patch: { claimToken, updatedAt } })

      const { late } = await store.transaction(async (tx) => {
        const [person] = await store.findRecipients(tx, { deliveryId: id, statuses: ['PENDING'] })

        await store.lockDelivery(tx, { id })

        // Starts while the takeover is not committed yet, and has to wait for it.
        const pending = store.updateRecipient({
          id: defined(person).id,
          deliveryId: id,
          claimToken,
          patch: { status: 'SENT', updatedAt },
        })

        await new Promise((resolve) => {
          setTimeout(resolve, 50)
        })
        await store.updateDelivery({ id, patch: { claimToken: randomUUID(), updatedAt } }, tx)

        return { late: pending }
      })

      expect(await late).toBeFalsy()
      expect(await statuses()).not.toMatchObject({ a: tables.names.SENT })
    })

    it('only goes again to those it certainly did not reach', async () => {
      const {
        people: statuses,
        reset,
        run,
        state,
        store,
      } = await delivery(['reached', 'refused', 'uncertain'])

      const first = await run((address) =>
        defined({ reached: accept, refused: refuse, uncertain: vanish }[address])(address),
      )

      expect(store.hasRecipients).toBeTruthy()
      expect(first).toMatchObject({ sent: 1, failed: 1, uncertain: 1 })
      expect(await statuses()).toStrictEqual({
        reached: tables.names.SENT,
        refused: tables.names.FAILED,
        uncertain: tables.names.FAILED,
      })

      const again = vi.fn<Send>(accept)

      expect(await run(again)).toMatchObject({ sent: 1, failed: 0, uncertain: 1 })
      expect(again.mock.calls).toStrictEqual([['refused']])
      expect(await state()).toStrictEqual([tables.names.FAILED, 2, DELIVERY_UNCERTAIN])

      await reset()

      const last = vi.fn<Send>(accept)

      expect(await run(last)).toMatchObject({ sent: 1, uncertain: 0 })
      expect(last.mock.calls).toStrictEqual([['uncertain']])
      expect(await state()).toStrictEqual([tables.names.SENT, 1, null])
    })
  })

  it('is reset in the transaction that requeues its task', async () => {
    const { id, runner, send, state } = await delivery()
    const attempts: Send[] = [vanish, accept]

    const { service, worker } = outbox.services(
      defineTasks()({
        'webhook.send': {
          internal: true,
          handler: {
            run: async () =>
              deliveryTaskOutcome(await runner.run({ id, ...send(defined(attempts.shift())) })),
            requeue: (_task, tx) => runner.reset({ id, tx }),
          },
        },
      }),
    )

    const task = await service.record({ kind: 'webhook.send', key: id, createdBy: 'test' })

    await worker.processDue()

    expect(await service.getTask(task.id)).toMatchObject({
      state: 'FAILED',
      code: DELIVERY_UNCERTAIN,
    })

    await service.requeue({ taskId: task.id, reason: 'checked with the provider' })

    expect(await state()).toStrictEqual([tables.names.PLANNED, 0, null])

    await until(async () => {
      await worker.processDue()

      return outbox.isDone(task.id)
    }, 'the second run')

    expect(await service.getTask(task.id)).toMatchObject({ result: { sent: 1, skipped: 0 } })
  })

  it('is kept by an outbox that builds its stores, from its definition', async () => {
    const { id, row, send } = await delivery(['ada'])
    const sent: unknown[] = []

    const service = new OutboxService({
      registry: {},
      adapter: outbox.adapter,
      createDeliveryStore: (definition: LucidDeliveryDefinition) =>
        createLucidDeliveryStore({ ...definition, db: client }),
      delivery: {
        onMessageSent: ({ definition, recipient }) => {
          sent.push([definition?.deliveries.table, recipient])
        },
      },
    })

    const runner = service.createDeliveryRunner<Receipt>({
      definition: { deliveries, recipients: people, columnNaming },
    })

    await runner.run({ id, ...send(accept) })

    expect(await row()).toMatchObject({ [tables.status]: tables.names.SENT })
    expect(sent).toStrictEqual([['webhook', 'ada']])
  })

  it('leaves the tasks alone while the outbox is faked, in a transaction of its own', async () => {
    const { service } = outbox.services(
      defineTasks()({ mail: { internal: true, handler: async () => taskDone() } }),
    )

    const before = await outbox.taskKeys()
    const fake = service.fake()

    await outbox.adapter.transaction((tx) =>
      service.recordIn(tx, { kind: 'mail', key: 'faked', createdBy: 'test' }),
    )
    service.restore()

    expect(fake.tasks()).toMatchObject([{ kind: 'mail', key: 'faked' }])
    expect(await outbox.taskKeys()).toStrictEqual(before)
  })
})

describe('statuses', () => {
  const db = new FakeLucidDatabase(knex({ client: 'pg' }))

  it('cannot share a name', () => {
    expect(() =>
      createLucidDeliveryStore({
        db,
        deliveries: { table: 'webhook', statuses: { PLANNED: 'open', PROCESSING: 'open' } },
      }),
    ).toThrow('share one name')
  })

  it('need a recipients table for each person', async () => {
    const store = createLucidDeliveryStore({ db, deliveries: { table: 'webhook' } })

    await expect(
      store.updateRecipient({
        id: '1',
        deliveryId: 'd',
        claimToken: 'mine',
        patch: { updatedAt: new Date() },
      }),
    ).rejects.toThrow('no recipients table')
  })
})
