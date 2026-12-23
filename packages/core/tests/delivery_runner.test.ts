import { describe, expect, test, vi } from 'vite-plus/test'
import {
  createMemoryAdapter,
  createMemoryDeliveryStore,
  DELIVERY_UNCERTAIN,
  deliveryEvent,
  DeliveryRunner,
  deliveryRunChannel,
  deliveryTaskOutcome,
  defineTasks,
  MemoryDatabase,
  OutboxService,
} from '../src/index.js'
import type {
  DeliveryMessage,
  DeliveryMessageSentEvent,
  DeliveryPlan,
  DeliveryRunnerConfig,
  MemoryTransaction,
} from '../src/index.js'
import { deferred, HOUR_MS, MINUTE_MS, outbox, recordingTelemetry } from './support.js'

class RefusedError extends Error {
  constructor(message = 'refused') {
    super(message)
    this.name = 'RefusedError'
  }
}

interface Receipt {
  id: string
}

type Message = DeliveryMessage<MemoryTransaction, Receipt>

type Send = (recipient: string) => Promise<Receipt | null>

type Config = Partial<DeliveryRunnerConfig<MemoryTransaction, Receipt>>

/** A delivery `d` that is one message, or that keeps a row for each of `people`. */
const delivery = async (
  options: Config & { people?: string[]; canSkip?: boolean; database?: MemoryDatabase } = {},
) => {
  const { people, canSkip, database, ...config } = options
  const store = createMemoryDeliveryStore({ recipients: people !== undefined, canSkip, database })
  const { telemetry, logs } = recordingTelemetry()

  const runner = new DeliveryRunner<MemoryTransaction, Receipt>({
    store,
    telemetry,
    mayHaveLeft: (error) => !(error instanceof RefusedError),
    ...config,
  })

  await store.add({ id: 'd', recipients: (people ?? []).map((id) => ({ id })) })

  return {
    store,
    runner,
    logs,
    row: () => {
      const row = store.delivery('d')

      if (!row) {
        throw new Error('The delivery is gone.')
      }

      return row
    },
    statuses: () =>
      Object.fromEntries(store.recipients('d').map((person) => [person.id, person.status])),
    reset: () => store.transaction((tx) => runner.reset({ id: 'd', tx })),
    run: (send: Send) =>
      runner.run({
        id: 'd',
        plan: async (ids) => ({
          messages: (people ? ids : ['only']).map((id) => message(id, send)),
        }),
      }),
  }
}

const message = (id: string, send: Send): Message => ({
  recipientId: id,
  recipient: `${id}@example.test`,
  prepare: async () => ({ send: () => send(id) }),
})

const accept = async (id: string) => ({ id })

const refuse = async (): Promise<never> => {
  throw new RefusedError('mailbox full')
}

const vanish = async (): Promise<never> => {
  throw new Error('socket hang up')
}

/** The answer to `a` is lost, `b` is refused, and everyone else is reached. */
const loseFirstRefuseSecond: Send = async (id) => {
  if (id === 'a') {
    return await vanish()
  }

  return await (id === 'b' ? refuse() : accept(id))
}

const sendToOne = async (): Promise<DeliveryPlan<MemoryTransaction, Receipt>> => ({
  messages: [message('a', accept)],
})

const sendToTwo = async () => ({ messages: [message('a', accept), message('b', accept)] })

const broken = async () => {
  throw new Error('no database')
}

describe('a single message', () => {
  test('is sent once', async () => {
    const { run, row } = await delivery()
    const send = vi.fn<Send>(accept)

    await expect(run(send)).resolves.toStrictEqual({
      claimed: true,
      sent: 1,
      failed: 0,
      skipped: 0,
      uncertain: 0,
      remaining: 0,
    })
    expect(row()).toMatchObject({
      status: 'SENT',
      attemptCount: 1,
      claimToken: null,
      claimExpiresAt: null,
      lastError: null,
      sentAt: expect.any(Date),
    })
    await expect(run(send)).resolves.toStrictEqual({
      claimed: false,
      uncertain: false,
      waitUntil: null,
    })
    expect(send).toHaveBeenCalledOnce()
  })

  test('is over in the transaction that marks it sent, so a crash right after sends nothing', async () => {
    const { store } = await delivery()
    const written: unknown[] = []
    let transactions = 0

    // The process dies once the claim and the sent mark are committed.
    const dying = {
      ...store,
      transaction: async <T>(run: (tx: MemoryTransaction) => Promise<T>) => {
        transactions += 1

        if (transactions > 2) {
          throw new Error('killed')
        }

        return await store.transaction(run)
      },
    }

    const send = vi.fn<Send>(accept)

    const plan = async () => ({
      messages: [
        {
          recipient: 'a',
          prepare: async () => ({
            send: () => send('a'),
            sent: async (tx: MemoryTransaction) => {
              const row = await store.lockDelivery(tx, { id: 'd' })

              written.push(row?.status)
            },
          }),
        },
      ],
    })

    await expect(new DeliveryRunner({ store: dying }).run({ id: 'd', plan })).rejects.toThrow(
      'killed',
    )
    expect(written).toStrictEqual(['PROCESSING'])
    expect(store.delivery('d')).toMatchObject({
      status: 'SENT',
      claimToken: null,
      claimedAt: null,
      claimExpiresAt: null,
      lastError: null,
      sentAt: expect.any(Date),
    })
    await expect(new DeliveryRunner({ store }).run({ id: 'd', plan })).resolves.toStrictEqual({
      claimed: false,
      uncertain: false,
      waitUntil: null,
    })
    expect(send).toHaveBeenCalledOnce()
  })

  test('is marked in flight before it leaves', async () => {
    const { run, row } = await delivery()

    await run(async (id) => {
      expect(row()).toMatchObject({
        status: 'PROCESSING',
        lastError: DELIVERY_UNCERTAIN,
        claimToken: expect.any(String),
      })

      return { id }
    })

    expect.assertions(1)
  })

  test('is retried when it was refused before leaving', async () => {
    const { runner, run, row, logs } = await delivery()
    const undone = vi.fn<() => Promise<void>>(async () => {})

    const first = await runner.run({
      id: 'd',
      plan: async () => ({
        messages: [{ recipient: 'a', prepare: async () => ({ send: refuse, refused: undone }) }],
      }),
    })

    expect(first).toMatchObject({ failed: 1, uncertain: 0 })
    expect(deliveryTaskOutcome(first)).toMatchObject({ type: 'RETRY', code: 'DELIVERY_FAILED' })
    expect(undone).toHaveBeenCalledOnce()
    expect(row()).toMatchObject({ status: 'FAILED', lastError: '1 recipient delivery failure(s).' })
    expect(logs).toMatchObject([{ level: 'error', fields: { delivery: { uncertain: false } } }])

    await expect(run(accept)).resolves.toMatchObject({ sent: 1 })
    expect(row()).toMatchObject({ status: 'SENT', attemptCount: 2 })
  })

  test('is retried when it could not be prepared', async () => {
    const { runner, row } = await delivery()

    const run = await runner.run({
      id: 'd',
      plan: async () => ({
        messages: [
          {
            recipient: 'a',
            prepare: async () => {
              throw new Error('no template')
            },
          },
        ],
      }),
    })

    expect(deliveryTaskOutcome(run).type).toBe('RETRY')
    expect(row().lastError).not.toBe(DELIVERY_UNCERTAIN)
  })

  test('is never sent again by itself when its answer was lost', async () => {
    const { run, row, logs } = await delivery()
    const first = await run(vanish)
    const send = vi.fn<Send>(accept)

    expect(first).toMatchObject({ uncertain: 1, failed: 0 })
    expect(deliveryTaskOutcome(first)).toMatchObject({ type: 'FAIL', code: DELIVERY_UNCERTAIN })
    expect(row()).toMatchObject({ status: 'FAILED', lastError: DELIVERY_UNCERTAIN })
    expect(logs).toMatchObject([{ fields: { delivery: { uncertain: true } } }])

    const second = await run(send)

    expect(second).toStrictEqual({ claimed: false, uncertain: true, waitUntil: null })
    expect(deliveryTaskOutcome(second)).toMatchObject({ type: 'FAIL', code: DELIVERY_UNCERTAIN })
    expect(send).not.toHaveBeenCalled()
  })

  test('takes any failed send for an uncertain one by default', async () => {
    const { run } = await delivery({ mayHaveLeft: undefined })

    await expect(run(refuse)).resolves.toMatchObject({ uncertain: 1, failed: 0 })
  })

  test('stays uncertain when its receipt or its sent mark could not be written', async () => {
    const receipt = await delivery({ onMessageSent: broken })

    await expect(receipt.run(accept)).resolves.toMatchObject({ uncertain: 1 })

    const mark = await delivery()

    await expect(
      mark.runner.run({
        id: 'd',
        plan: async () => ({
          messages: [
            {
              recipient: 'a',
              prepare: async () => ({ send: async () => ({ id: 'r' }), sent: broken }),
            },
          ],
        }),
      }),
    ).resolves.toMatchObject({ uncertain: 1 })
    expect(mark.row().status).toBe('FAILED')
  })

  test('is uncertain after its process died while sending', async () => {
    const { store, run } = await delivery()
    const send = vi.fn<Send>(accept)

    await store.transaction((tx) =>
      store.updateDelivery(
        {
          id: 'd',
          patch: {
            status: 'PROCESSING',
            claimToken: 'dead',
            claimExpiresAt: new Date(Date.now() - 1),
            lastError: DELIVERY_UNCERTAIN,
            updatedAt: new Date(),
          },
        },
        tx,
      ),
    )

    await expect(run(send)).resolves.toMatchObject({ claimed: false, uncertain: true })
    expect(send).not.toHaveBeenCalled()
  })

  test('hands its receipt over, unless the person declined it', async () => {
    const onMessageSent = vi.fn<NonNullable<Config['onMessageSent']>>(async () => {})
    const { run, runner, reset } = await delivery({ onMessageSent, people: ['a', 'b'] })

    await run(async (id) => (id === 'a' ? { id: 'receipt' } : null))

    expect(onMessageSent.mock.calls).toStrictEqual([
      [
        {
          name: 'delivery',
          deliveryId: 'd',
          recipientId: 'a',
          recipient: 'a@example.test',
          receipt: { id: 'receipt' },
        },
      ],
    ])
    expect(runner).toBeInstanceOf(DeliveryRunner)

    await reset()
  })

  test('waits for its planned time, and for ever without one', async () => {
    const { store, runner } = await delivery()
    const plannedAt = new Date(Date.now() + HOUR_MS)

    await store.add({ id: 'later', plannedAt })
    await store.add({ id: 'unplanned', plannedAt: null })

    const early = await runner.run({ id: 'later', plan: sendToOne })

    expect(early).toStrictEqual({ claimed: false, uncertain: false, waitUntil: plannedAt })
    expect(deliveryTaskOutcome(early)).toStrictEqual(
      expect.objectContaining({ type: 'WAIT', until: plannedAt }),
    )
    await expect(
      runner.run({ id: 'later', now: plannedAt, plan: sendToOne }),
    ).resolves.toMatchObject({
      sent: 1,
    })

    const unplanned = await runner.run({ id: 'unplanned', plan: sendToOne })

    expect(deliveryTaskOutcome(unplanned)).toMatchObject({ type: 'SKIP', reason: 'NOT_PENDING' })
    await expect(runner.run({ id: 'missing', plan: sendToOne })).resolves.toMatchObject({
      claimed: false,
    })
  })
})

const failingPlan = async () => {
  throw new Error('no plan')
}

describe('the claim', () => {
  test('sends a message once when two runs start together', async () => {
    const { run } = await delivery()
    const gate = deferred()

    const send = vi.fn<Send>(async (id) => {
      await gate.promise

      return { id }
    })

    const first = run(send)
    const second = await run(send)

    expect(second).toStrictEqual({ claimed: false, uncertain: false, waitUntil: expect.any(Date) })
    expect(deliveryTaskOutcome(second)).toMatchObject({ type: 'WAIT', reason: 'DELIVERY_HELD' })

    gate.resolve()

    await expect(first).resolves.toMatchObject({ sent: 1 })
    expect(send).toHaveBeenCalledOnce()
  })

  test('starts no message once it expired or its task was stopped', async () => {
    const send = vi.fn<Send>(accept)
    const expired = await delivery({ options: { deliveryClaimLeaseMs: 0 } })
    const stopped = await delivery()

    await expect(expired.run(send)).resolves.toMatchObject({ failed: 0, remaining: 1 })
    await expect(
      stopped.runner.run({
        id: 'd',
        signal: AbortSignal.abort(),
        plan: async () => ({ messages: [message('a', send)] }),
      }),
    ).resolves.toMatchObject({ failed: 0, remaining: 1 })
    expect(send).not.toHaveBeenCalled()
    expect(stopped.row()).toMatchObject({ status: 'PLANNED', claimToken: null, lastError: null })
  })

  test('sends nothing once preparing the message outlasted it', async () => {
    const send = vi.fn<Send>(accept)
    const slow = await delivery({ people: ['a'], options: { deliveryClaimLeaseMs: 20 } })
    const stopped = await delivery()
    const task = new AbortController()

    const planAfter = (wait: () => Promise<void>) => async () => ({
      messages: [
        {
          ...message('a', send),
          prepare: async () => {
            await wait()

            return { send: () => send('a') }
          },
        },
      ],
    })

    await expect(
      slow.runner.run({
        id: 'd',
        plan: planAfter(
          () =>
            new Promise((resolve) => {
              setTimeout(resolve, 30)
            }),
        ),
      }),
    ).resolves.toMatchObject({ failed: 0, remaining: 1 })
    await expect(
      stopped.runner.run({
        id: 'd',
        signal: task.signal,
        plan: planAfter(async () => task.abort()),
      }),
    ).resolves.toMatchObject({ failed: 0, remaining: 1 })
    expect(send).not.toHaveBeenCalled()
    expect(slow.statuses()).toStrictEqual({ a: 'PENDING' })
  })

  test('protects each person once another run took the delivery over', async () => {
    const { store, run, runner, statuses, logs } = await delivery({ people: ['a', 'b'] })
    const send = vi.fn<Send>(accept)

    const takeOver = async () => {
      await store.updateDelivery({
        id: 'd',
        patch: { claimToken: 'another', updatedAt: new Date() },
      })
    }

    await runner.run({
      id: 'd',
      plan: async () => ({
        messages: [
          {
            ...message('a', send),
            prepare: async () => {
              await takeOver()

              return { send: () => send('a') }
            },
          },
        ],
      }),
    })

    expect(send).not.toHaveBeenCalled()
    expect(statuses()).toStrictEqual({ a: 'PENDING', b: 'PENDING' })

    await store.updateDelivery({
      id: 'd',
      patch: { status: 'PLANNED', claimToken: null, claimExpiresAt: null, updatedAt: new Date() },
    })

    // Its answer comes after the takeover: what the new run knows is not overwritten.
    const late = await run(async (id) => {
      await takeOver()

      return { id }
    })

    expect(late).toMatchObject({ sent: 0, uncertain: 2 })
    expect(statuses()).toStrictEqual({ a: 'PROCESSING', b: 'PROCESSING' })
    expect(logs.map((log) => log.error?.message)).toStrictEqual([
      'Another run took this delivery of delivery over.',
      'Another run took this delivery of delivery over.',
    ])
  })

  test('leaves the delivery alone once another run took it over', async () => {
    const { store, run, row } = await delivery()

    await run(async (id) => {
      await store.transaction((tx) =>
        store.updateDelivery(
          { id: 'd', patch: { claimToken: 'another', updatedAt: new Date() } },
          tx,
        ),
      )

      return { id }
    })

    expect(row()).toMatchObject({ status: 'PROCESSING', claimToken: 'another' })
  })

  test('is given back when the plan fails', async () => {
    const { runner, run, row } = await delivery()

    await expect(runner.run({ id: 'd', plan: failingPlan })).rejects.toThrow('no plan')
    expect(row()).toMatchObject({ status: 'FAILED', claimToken: null })
    await expect(run(accept)).resolves.toMatchObject({ sent: 1 })
  })
})

describe('a plan whose progress could not be kept', () => {
  test('is refused before anything leaves', async () => {
    const send = vi.fn<Send>(accept)
    const single = await delivery()
    const people = await delivery({ people: ['a', 'b'] })

    await expect(
      single.runner.run({
        id: 'd',
        plan: async () => ({ messages: [message('a', send), message('b', send)] }),
      }),
    ).rejects.toMatchObject({ code: 'E_DELIVERY_INVALID_PLAN' })
    await expect(
      people.runner.run({
        id: 'd',
        plan: async () => ({
          messages: [message('a', send), { ...message('b', send), recipientId: undefined }],
        }),
      }),
    ).rejects.toMatchObject({ code: 'E_DELIVERY_INVALID_PLAN' })
    expect(send).not.toHaveBeenCalled()
    expect(single.row()).toMatchObject({ status: 'FAILED', claimToken: null })
    expect(people.statuses()).toStrictEqual({ a: 'PENDING', b: 'PENDING' })

    // The claim was given back, so a corrected plan still leaves.
    await expect(single.run(send)).resolves.toMatchObject({ sent: 1 })
  })
})

const skipEveryone = async () => ({ skipped: 2, reason: 'The event was cancelled.' })

const planWithout =
  (gone: string[]) =>
  async (ids: string[]): Promise<DeliveryPlan<MemoryTransaction, Receipt>> => ({
    messages: ids.map((id) =>
      gone.includes(id)
        ? { ...message(id, accept), prepare: async () => null }
        : message(id, accept),
    ),
  })

describe('a message for each person', () => {
  test('fails for some without being sent twice to the others', async () => {
    const { run, row, statuses } = await delivery({ people: ['a', 'b', 'c'] })
    const sent: string[] = []

    const send = (refused: string[]) => async (id: string) => {
      if (refused.includes(id)) {
        throw new RefusedError()
      }

      sent.push(id)

      return { id }
    }

    const first = await run(send(['b']))

    expect(first).toMatchObject({ sent: 2, failed: 1 })
    expect(deliveryTaskOutcome(first).type).toBe('RETRY')
    expect(statuses()).toStrictEqual({ a: 'SENT', b: 'FAILED', c: 'SENT' })
    expect(row().status).toBe('FAILED')

    await expect(run(send([]))).resolves.toMatchObject({ sent: 1, failed: 0 })
    expect(sent).toStrictEqual(['a', 'c', 'b'])
    expect(row().status).toBe('SENT')
  })

  test('retries the refused, never the uncertain', async () => {
    const { run, row, statuses } = await delivery({ people: ['a', 'b', 'c'] })
    const first = await run(loseFirstRefuseSecond)

    expect(first).toMatchObject({ sent: 1, failed: 1, uncertain: 1 })
    expect(deliveryTaskOutcome(first).type).toBe('RETRY')

    const send = vi.fn<Send>(accept)
    const second = await run(send)

    expect(send.mock.calls).toStrictEqual([['b']])
    expect(second).toMatchObject({ sent: 1, failed: 0, uncertain: 1 })
    expect(deliveryTaskOutcome(second)).toMatchObject({ type: 'FAIL', code: DELIVERY_UNCERTAIN })
    expect(statuses()).toStrictEqual({ a: 'FAILED', b: 'SENT', c: 'SENT' })
    expect(row()).toMatchObject({ status: 'FAILED', lastError: DELIVERY_UNCERTAIN })
  })

  test('sends a few at a time', async () => {
    const people = Array.from({ length: 10 }, (_, index) => `p${index}`)
    const { run } = await delivery({ people, options: { deliveryConcurrency: 3 } })
    let active = 0
    let peak = 0

    await run(async (id) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => {
        setTimeout(resolve, 1)
      })
      active -= 1

      return { id }
    })

    expect(peak).toBe(3)
  })

  test('skips whoever no longer qualifies', async () => {
    const some = await delivery({ people: ['a', 'b'] })

    await expect(some.runner.run({ id: 'd', plan: planWithout(['a']) })).resolves.toMatchObject({
      sent: 1,
      skipped: 1,
    })
    expect(some.statuses()).toStrictEqual({ a: 'SKIPPED', b: 'SENT' })
    expect(some.row().status).toBe('SENT')

    const none = await delivery({ people: ['a'] })

    await none.runner.run({ id: 'd', plan: planWithout(['a']) })

    expect(none.row()).toMatchObject({ status: 'SKIPPED', skippedAt: expect.any(Date) })
  })

  test('skips everyone when the plan says so', async () => {
    const { runner, row, statuses } = await delivery({ people: ['a', 'b'] })
    const run = await runner.run({ id: 'd', plan: skipEveryone })

    expect(deliveryTaskOutcome(run)).toMatchObject({
      type: 'DONE',
      result: { sent: 0, skipped: 2 },
    })
    expect(row()).toMatchObject({ status: 'SKIPPED', lastError: 'The event was cancelled.' })
    expect(statuses()).toStrictEqual({ a: 'SKIPPED', b: 'SKIPPED' })

    const strict = await delivery({ canSkip: false })

    await strict.runner.run({ id: 'd', plan: skipEveryone })

    expect(strict.row().status).toBe('FAILED')
  })

  test('keeps the uncertain for an operator when the plan skips everyone', async () => {
    const { run, runner, row, statuses, store } = await delivery({ people: ['a', 'b'] })

    await run(loseFirstRefuseSecond)

    const skipped = await runner.run({ id: 'd', plan: skipEveryone })

    expect(skipped).toStrictEqual({
      claimed: true,
      failed: 0,
      sent: 0,
      skipped: 2,
      uncertain: 1,
      remaining: 0,
    })
    expect(deliveryTaskOutcome(skipped)).toMatchObject({ type: 'FAIL', code: DELIVERY_UNCERTAIN })
    expect(row()).toMatchObject({ status: 'FAILED', lastError: DELIVERY_UNCERTAIN })
    expect(statuses()).toStrictEqual({ a: 'FAILED', b: 'SKIPPED' })
    expect(store.recipients('d')[0]?.lastError).toBe(DELIVERY_UNCERTAIN)
  })

  test('carries on in another run when its claim ends first, without spending a retry', async () => {
    const people = ['a', 'b', 'c', 'd', 'e']

    const { runner, run, row, statuses } = await delivery({
      people,
      options: { deliveryConcurrency: 2 },
    })

    const task = new AbortController()

    const first = await runner.run({
      id: 'd',
      signal: task.signal,
      plan: async (ids) => ({
        messages: ids.map((id) =>
          message(id, async () => {
            task.abort()

            return { id }
          }),
        ),
      }),
    })

    expect(first).toMatchObject({ sent: 2, failed: 0, uncertain: 0, remaining: 3 })
    expect(deliveryTaskOutcome(first)).toStrictEqual({ type: 'AGAIN', at: expect.any(Date) })
    expect(row()).toMatchObject({ status: 'PLANNED', claimToken: null, lastError: null })
    expect(statuses()).toMatchObject({ a: 'SENT', b: 'SENT', c: 'PENDING' })

    const send = vi.fn<Send>(accept)

    await expect(run(send)).resolves.toMatchObject({ sent: 3, remaining: 0 })
    expect(send.mock.calls.flat()).toStrictEqual(['c', 'd', 'e'])
    expect(row().status).toBe('SENT')
  })
})

/**
 * A delivery `d` that is a message for each of `people` without a row for them: it files whom it
 * reached itself, as a column of its table would.
 */
const severalInTurn = async (options: Config = {}) => {
  const setup = await delivery({ sequentialMessages: true, ...options })
  const reached: string[] = []

  return {
    ...setup,
    reached,
    run: (
      send: Send,
      { people = ['a', 'b'], signal }: { people?: string[]; signal?: AbortSignal } = {},
    ) =>
      setup.runner.run({
        id: 'd',
        signal,
        plan: async () => ({
          messages: people
            .filter((id) => !reached.includes(id))
            .map((id) => ({
              recipient: id,
              prepare: async () => ({
                send: () => send(id),
                sent: async () => {
                  reached.push(id)
                },
              }),
            })),
        }),
      }),
  }
}

describe('several messages without a row for each person', () => {
  test('leave one at a time, and the delivery stays open until the last', async () => {
    const people = ['a', 'b', 'c']
    const { run, row, reached } = await severalInTurn({ options: { deliveryConcurrency: 4 } })
    const seen: unknown[] = []
    let active = 0
    let peak = 0

    const result = await run(
      async (id) => {
        active += 1
        peak = Math.max(peak, active)
        seen.push([id, [...reached], row().status, row().lastError, row().sentAt])
        await new Promise((resolve) => {
          setTimeout(resolve, 1)
        })
        active -= 1

        return { id }
      },
      { people },
    )

    expect(peak).toBe(1)
    expect(seen).toStrictEqual([
      ['a', [], 'PROCESSING', DELIVERY_UNCERTAIN, null],
      ['b', ['a'], 'PROCESSING', DELIVERY_UNCERTAIN, null],
      ['c', ['a', 'b'], 'PROCESSING', DELIVERY_UNCERTAIN, null],
    ])
    expect(result).toStrictEqual({
      claimed: true,
      sent: 3,
      failed: 0,
      skipped: 0,
      uncertain: 0,
      remaining: 0,
    })
    expect(reached).toStrictEqual(people)
    expect(row()).toMatchObject({
      status: 'SENT',
      attemptCount: 1,
      claimToken: null,
      lastError: null,
      sentAt: expect.any(Date),
    })
  })

  test('are retried only for those refused, wherever they were in the plan', async () => {
    for (const refused of ['a', 'b']) {
      const { run, row, reached } = await severalInTurn()
      const other = refused === 'a' ? 'b' : 'a'
      const first = await run((id) => (id === refused ? refuse() : accept(id)))

      expect(first).toMatchObject({ sent: 1, failed: 1, uncertain: 0, remaining: 0 })
      expect(deliveryTaskOutcome(first).type).toBe('RETRY')
      expect(reached).toStrictEqual([other])
      expect(row()).toMatchObject({
        status: 'FAILED',
        claimToken: null,
        lastError: '1 recipient delivery failure(s).',
        sentAt: null,
      })

      const send = vi.fn<Send>(accept)

      await expect(run(send)).resolves.toMatchObject({ sent: 1, failed: 0 })
      expect(send.mock.calls).toStrictEqual([[refused]])
      expect(row()).toMatchObject({ status: 'SENT', attemptCount: 2, lastError: null })
    }
  })

  test.each([
    ['sent', accept],
    ['refused', refuse],
    ['skipped', null],
  ])('keep the mark of an uncertain one when the next is %s', async (_how, next) => {
    const { runner, row, reached, run } = await severalInTurn()
    const marks: unknown[] = []

    const uncertain = await runner.run({
      id: 'd',
      plan: async () => ({
        messages: [
          { recipient: 'a', prepare: async () => ({ send: vanish }) },
          { recipient: 'b', prepare: async () => next && { send: () => next('b') } },
          {
            recipient: 'c',
            prepare: async () => {
              // Were this process to die here, the next run would still see the mark.
              marks.push([row().status, row().lastError])

              return null
            },
          },
        ],
      }),
    })

    expect(marks).toStrictEqual([['PROCESSING', DELIVERY_UNCERTAIN]])
    expect(uncertain).toMatchObject({ uncertain: 1 })
    expect(row()).toMatchObject({
      status: 'FAILED',
      claimToken: null,
      lastError: DELIVERY_UNCERTAIN,
      sentAt: null,
    })

    const send = vi.fn<Send>(accept)
    const second = await run(send)

    expect(deliveryTaskOutcome(second)).toMatchObject({ type: 'FAIL', code: DELIVERY_UNCERTAIN })
    expect(send).not.toHaveBeenCalled()
    expect(reached).toStrictEqual([])
  })

  test('stay uncertain when the last one is, and only a reset sends it again', async () => {
    const { run, reset, row, reached } = await severalInTurn()
    const first = await run((id) => (id === 'b' ? vanish() : accept(id)))

    expect(first).toMatchObject({ sent: 1, failed: 0, uncertain: 1 })
    expect(deliveryTaskOutcome(first)).toMatchObject({ type: 'FAIL', code: DELIVERY_UNCERTAIN })
    expect(row()).toMatchObject({ status: 'FAILED', lastError: DELIVERY_UNCERTAIN })
    expect(reached).toStrictEqual(['a'])

    await reset()

    const send = vi.fn<Send>(accept)

    await expect(run(send)).resolves.toMatchObject({ sent: 1, uncertain: 0 })
    expect(send.mock.calls).toStrictEqual([['b']])
    expect(row().status).toBe('SENT')
  })

  test('stop when the task is stopped, and the next run carries on', async () => {
    const { run, row, reached } = await severalInTurn()
    const task = new AbortController()

    const stopping = vi.fn<Send>(async (id) => {
      task.abort()

      return { id }
    })

    const first = await run(stopping, { signal: task.signal })

    expect(first).toMatchObject({ sent: 1, failed: 0, uncertain: 0, remaining: 1 })
    expect(deliveryTaskOutcome(first).type).toBe('AGAIN')
    expect(stopping.mock.calls).toStrictEqual([['a']])
    expect(row()).toMatchObject({ status: 'PLANNED', claimToken: null, lastError: null })

    await expect(run(accept)).resolves.toMatchObject({ sent: 1, remaining: 0 })
    expect(reached).toStrictEqual(['a', 'b'])
    expect(row().status).toBe('SENT')
  })

  test('stop without preparing the next once another run took the delivery over', async () => {
    const { store, runner, row } = await severalInTurn()
    const prepared: string[] = []

    const takeOver = async () => {
      await store.updateDelivery({
        id: 'd',
        patch: { claimToken: 'another', lastError: null, updatedAt: new Date() },
      })
    }

    const plan = (when: 'preparing' | 'sending') => async () => ({
      messages: ['a', 'b', 'c'].map((id) => ({
        recipient: id,
        prepare: async () => {
          prepared.push(id)

          if (id === 'b' && when === 'preparing') {
            await takeOver()
          }

          return {
            send: async () => {
              if (id === 'b') {
                await takeOver()
              }

              return { id }
            },
          }
        },
      })),
    })

    await expect(runner.run({ id: 'd', plan: plan('sending') })).resolves.toMatchObject({
      sent: 1,
      failed: 0,
      uncertain: 1,
      remaining: 1,
    })
    // What the other run knows is not overwritten.
    expect(row()).toMatchObject({ status: 'PROCESSING', claimToken: 'another', lastError: null })

    await store.updateDelivery({
      id: 'd',
      patch: { status: 'PLANNED', claimToken: null, claimExpiresAt: null, updatedAt: new Date() },
    })

    await expect(runner.run({ id: 'd', plan: plan('preparing') })).resolves.toMatchObject({
      sent: 1,
      failed: 0,
      uncertain: 0,
      remaining: 2,
    })
    expect(row()).toMatchObject({ status: 'PROCESSING', claimToken: 'another', lastError: null })
    expect(prepared).toStrictEqual(['a', 'b', 'a', 'b'])
  })

  test('are over when a later run finds nobody left to reach', async () => {
    const { store, run, row, reached } = await severalInTurn()

    // The process dies between the last message and the end of the delivery.
    const dying = new DeliveryRunner<MemoryTransaction, Receipt>({
      sequentialMessages: true,
      options: { deliveryClaimLeaseMs: 20 },
      store: {
        ...store,
        lockDelivery: async (tx, input) => {
          if (input.claimToken) {
            throw new Error('killed')
          }

          return await store.lockDelivery(tx, input)
        },
      },
    })

    await expect(
      dying.run({
        id: 'd',
        plan: async () => ({
          messages: ['a', 'b'].map((id) => ({
            recipient: id,
            prepare: async () => ({
              send: () => accept(id),
              sent: async () => {
                reached.push(id)
              },
            }),
          })),
        }),
      }),
    ).rejects.toThrow('killed')
    expect(reached).toStrictEqual(['a', 'b'])
    expect(row()).toMatchObject({ status: 'PROCESSING', lastError: null })

    await new Promise((resolve) => {
      setTimeout(resolve, 30)
    })

    const send = vi.fn<Send>(accept)

    await expect(run(send)).resolves.toMatchObject({ claimed: true, sent: 0, failed: 0 })
    expect(send).not.toHaveBeenCalled()
    expect(row().status).toBe('SENT')
  })

  test('change nothing for a delivery with a row for each person', async () => {
    const { run, statuses, row } = await delivery({ people: ['a', 'b'], sequentialMessages: true })

    await expect(run(loseFirstRefuseSecond)).resolves.toMatchObject({ uncertain: 1, failed: 1 })
    expect(statuses()).toStrictEqual({ a: 'FAILED', b: 'FAILED' })
    await expect(run(accept)).resolves.toMatchObject({ sent: 1, uncertain: 1 })
    expect(row()).toMatchObject({ status: 'FAILED', lastError: DELIVERY_UNCERTAIN })
  })
})

describe('the outcome of a run that ended before its last message', () => {
  const partial = {
    claimed: true,
    sent: 0,
    failed: 0,
    skipped: 0,
    uncertain: 0,
    remaining: 2,
  } as const

  test.each([
    ['AGAIN', 'some were reached', { ...partial, sent: 1 }],
    [
      'AGAIN',
      'one stayed uncertain, and the others are still to reach',
      { ...partial, sent: 1, uncertain: 1 },
    ],
    ['RETRY', 'one was refused', { ...partial, sent: 1, failed: 1 }],
    ['RETRY', 'it got through nobody, so it would start over for ever', partial],
  ])('is %s when %s', (type, _why, run) => {
    expect(deliveryTaskOutcome(run).type).toBe(type)
  })
})

describe("an operator's reset", () => {
  test('plans the uncertain and the failed again, and nobody else', async () => {
    const { run, reset, row, statuses } = await delivery({ people: ['a', 'b', 'c'] })

    await run(loseFirstRefuseSecond)
    await reset()

    expect(row()).toMatchObject({ status: 'PLANNED', attemptCount: 0, lastError: null })
    expect(statuses()).toStrictEqual({ a: 'PENDING', b: 'PENDING', c: 'SENT' })

    const send = vi.fn<Send>(accept)

    await run(send)

    expect(send.mock.calls).toStrictEqual([['a'], ['b']])
    expect(row().status).toBe('SENT')
  })

  test('lets a single uncertain message leave again', async () => {
    const { run, reset } = await delivery()

    await run(vanish)
    await reset()

    await expect(run(accept)).resolves.toMatchObject({ sent: 1 })
  })

  test('leaves alone what was sent and what is being sent', async () => {
    const sent = await delivery()

    await sent.run(accept)
    await sent.reset()

    expect(sent.row().status).toBe('SENT')

    const sending = await delivery()

    await sending.run(async (id) => {
      await sending.reset()

      return { id }
    })

    expect(sending.row().status).toBe('SENT')
  })

  test('happens with the requeue of its task, or not at all', async () => {
    const database = new MemoryDatabase()
    const setup = await delivery({ database })

    const { adapter, service, worker, only } = outbox(
      defineTasks<string, MemoryTransaction>()({
        send: {
          internal: true,
          handler: {
            run: async (task) =>
              deliveryTaskOutcome(await setup.run(task.runs === 1 ? vanish : accept)),
            async requeue(task, tx) {
              await setup.runner.reset({ id: task.key, tx })
            },
          },
        },
      }),
      { adapter: createMemoryAdapter({ database }) },
    )

    await service.record({ kind: 'send', key: 'd', createdBy: 'test' })
    await worker.processDue()

    expect(only()).toMatchObject({ state: 'FAILED', code: DELIVERY_UNCERTAIN })

    await service.requeue({ taskId: only().id, reason: 'Checked with the provider.' })
    await worker.processDue()

    expect(adapter.tasks().at(-1)?.state).toBe('DONE')
    expect(setup.row().status).toBe('SENT')
  })
})

test('a run is traced, and summed up for a wide event', async () => {
  const { run } = await delivery({ name: 'invitation' })
  const seen: unknown[] = []

  const onRun = {
    asyncEnd: (traced: { id: string; name: string; run?: unknown }) => {
      seen.push([traced.id, traced.name, traced.run])
    },
  }

  deliveryRunChannel.subscribe(onRun)

  const result = await run(accept)

  deliveryRunChannel.unsubscribe(onRun)

  expect(seen).toStrictEqual([['d', 'invitation', result]])
  expect(deliveryEvent(result)).toStrictEqual({
    delivery: { sent: 1, failed: 0, skipped: 0, uncertain: 0, remaining: 0 },
    outcome: 'succeeded',
  })
  expect(deliveryEvent({ claimed: false, uncertain: true, waitUntil: null })).toMatchObject({
    outcome: 'failed',
  })
  expect(
    deliveryEvent({ claimed: false, uncertain: false, waitUntil: new Date(MINUTE_MS) }),
  ).toMatchObject({ outcome: 'not-claimed' })
})

/** How many of six people are being written to at once, at most. */
const mostAtOnce = async (
  options: DeliveryRunnerConfig['options'],
  outboxOptions: DeliveryRunnerConfig['options'],
) => {
  const { service } = outbox({}, { options: outboxOptions })
  const store = createMemoryDeliveryStore({ recipients: true })
  const ids = ['1', '2', '3', '4', '5', '6']
  let sending = 0
  let most = 0

  await store.add({ id: 'd', recipients: ids.map((id) => ({ id })) })
  await service.createDeliveryRunner({ store, options }).run({
    id: 'd',
    plan: async () => ({
      messages: ids.map((id) => ({
        recipientId: id,
        recipient: id,
        prepare: async () => ({
          send: async () => {
            sending += 1
            most = Math.max(most, sending)
            await new Promise((resolve) => {
              setTimeout(resolve, 5)
            })
            sending -= 1

            return { id }
          },
        }),
      })),
    }),
  })

  return most
}

/** One message to Ann, sent by `send`. */
const planOf = (send: () => Promise<unknown>) => async () => ({
  messages: [{ recipient: 'ann', prepare: async () => ({ send }) }],
})

describe('a runner made by the outbox', () => {
  test('has the options of the outbox, but for those it is given', async () => {
    await expect(mostAtOnce(undefined, { deliveryConcurrency: 2 })).resolves.toBe(2)
    await expect(
      mostAtOnce({ deliveryConcurrency: undefined }, { deliveryConcurrency: 2 }),
    ).resolves.toBe(2)
    await expect(mostAtOnce({ deliveryConcurrency: 3 }, { deliveryConcurrency: 2 })).resolves.toBe(
      3,
    )
  })

  test('sends several messages in turn when it is told to', async () => {
    const { service } = outbox({})
    const store = createMemoryDeliveryStore()

    await store.add({ id: 'd' })

    await expect(
      service.createDeliveryRunner({ store }).run({ id: 'd', plan: sendToTwo }),
    ).rejects.toMatchObject({ code: 'E_DELIVERY_INVALID_PLAN' })
    await expect(
      service
        .createDeliveryRunner({ store, sequentialMessages: true })
        .run({ id: 'd', plan: sendToTwo }),
    ).resolves.toMatchObject({ sent: 2 })
    expect(store.delivery('d')?.status).toBe('SENT')
  })

  test('has the lease of the outbox', async () => {
    const { service } = outbox({}, { options: { deliveryClaimLeaseMs: HOUR_MS } })
    const store = createMemoryDeliveryStore()
    let lease = 0

    await store.add({ id: 'd' })
    await service.createDeliveryRunner({ store }).run({
      id: 'd',
      plan: async () => {
        lease = (store.delivery('d')?.claimExpiresAt?.getTime() ?? 0) - Date.now()

        return { skipped: 1 }
      },
    })

    expect(lease).toBeGreaterThan(HOUR_MS - MINUTE_MS)
    expect(lease).toBeLessThanOrEqual(HOUR_MS)
  })

  test('reports to the telemetry of the outbox, unless it is given its own', async () => {
    const shared = recordingTelemetry()
    const own = recordingTelemetry()
    const { service } = outbox({}, { telemetry: shared.telemetry })

    for (const telemetry of [undefined, own.telemetry]) {
      const store = createMemoryDeliveryStore()

      await store.add({ id: 'd' })
      await service.createDeliveryRunner({ store, telemetry }).run({
        id: 'd',
        plan: async () => ({
          messages: [
            {
              recipient: 'ann',
              prepare: async () => {
                throw new Error('no template')
              },
            },
          ],
        }),
      })
    }

    expect(shared.logs).toHaveLength(1)
    expect(own.logs).toHaveLength(1)
  })

  test('keeps its delivery where the outbox does, from its definition', async () => {
    const definition = { table: 'invoice_mail', subjectType: 'invoice' }
    const store = createMemoryDeliveryStore()
    const createDeliveryStore = vi.fn<(given: typeof definition) => typeof store>(() => store)

    const service = new OutboxService({
      registry: {},
      adapter: createMemoryAdapter(),
      createDeliveryStore,
    })

    await store.add({ id: 'd' })

    const runner = service.createDeliveryRunner({ definition, sequentialMessages: true })

    await expect(runner.run({ id: 'd', plan: sendToTwo })).resolves.toMatchObject({ sent: 2 })
    expect(createDeliveryStore.mock.calls).toStrictEqual([[definition]])
    expect(store.delivery('d')?.status).toBe('SENT')
  })

  test('is refused for a definition when the outbox cannot build its store', () => {
    const { service } = outbox({})

    expect(() => service.createDeliveryRunner({ definition: {} })).toThrow(
      expect.objectContaining({ code: 'E_DELIVERY_STORE_NOT_CONFIGURED' }),
    )
  })

  test('does what the outbox says of every delivery, unless it is told otherwise', async () => {
    const definition = { subjectType: 'invoice' }
    const shared = vi.fn<(event: DeliveryMessageSentEvent) => void>()
    const own = vi.fn<(event: DeliveryMessageSentEvent) => void>()
    const database = new MemoryDatabase()
    const stores = new Map<unknown, ReturnType<typeof createMemoryDeliveryStore>>()

    const service = new OutboxService({
      registry: {},
      adapter: createMemoryAdapter({ database }),
      createDeliveryStore: (given: { subjectType: string }) => {
        const store = createMemoryDeliveryStore({ database })

        stores.set(given, store)

        return store
      },
      delivery: {
        mayHaveLeft: (error) => !(error instanceof RefusedError),
        onMessageSent: shared,
      },
    })

    const store = createMemoryDeliveryStore()

    const sent = planOf(async () => 'receipt')
    const defined = service.createDeliveryRunner({ definition, name: 'invoice' })

    await stores.get(definition)?.add({ id: 'd' })
    await store.add({ id: 'd' })
    await defined.run({ id: 'd', plan: sent })
    await service
      .createDeliveryRunner({ store, name: 'letter', onMessageSent: undefined })
      .run({ id: 'd', plan: sent })

    const event = { deliveryId: 'd', recipientId: null, recipient: 'ann', receipt: 'receipt' }

    expect(shared.mock.calls).toStrictEqual([
      [{ ...event, name: 'invoice', definition }],
      [{ ...event, name: 'letter' }],
    ])

    const refused = planOf(async () => {
      throw new RefusedError()
    })

    await store.add({ id: 'refused' })
    await store.add({ id: 'unsure' })
    await service.createDeliveryRunner({ store }).run({ id: 'refused', plan: refused })
    await service
      .createDeliveryRunner({ store, mayHaveLeft: () => true, onMessageSent: own })
      .run({ id: 'unsure', plan: refused })

    // The outbox knows this error to come before anything leaves. The second runner does not.
    expect(store.delivery('refused')?.lastError).not.toBe(DELIVERY_UNCERTAIN)
    expect(store.delivery('unsure')?.lastError).toBe(DELIVERY_UNCERTAIN)

    await store.add({ id: 'own' })
    await service.createDeliveryRunner({ store, onMessageSent: own }).run({ id: 'own', plan: sent })

    expect(own).toHaveBeenCalledOnce()
    expect(shared).toHaveBeenCalledTimes(2)
  })
})
