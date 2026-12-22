import vine from '@vinejs/vine'
import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'
import {
  defineTask,
  defineTasks,
  OutboxValidationError,
  readPayload,
  taskDone,
  unchecked,
  validateSchema,
} from '../src/index.js'
import type { AnySchema } from '../src/index.js'
import { outbox } from './support.js'

const context = { kind: 'mail.send', phase: 'payload' as const }

/** The same contract in both libraries: an address, and how many copies, as a number or its text. */
const schemas = {
  zod: z.object({
    to: z.email(),
    copies: z.coerce.number<number | string>().default(1),
  }),
  vine: vine.create({
    to: vine.string().email(),
    copies: vine.number(),
  }),
}

const caught = async (run: () => Promise<unknown>) => {
  try {
    await run()
  } catch (error) {
    if (error instanceof OutboxValidationError) {
      return error
    }

    throw error
  }

  throw new Error('Expected a validation error.')
}

const schemaOf = (validate: AnySchema['~standard']['validate']): AnySchema => ({
  '~standard': { version: 1, vendor: 'test', validate },
})

describe(validateSchema, () => {
  test.each(Object.entries(schemas))('returns the output of a %s schema', async (_name, schema) => {
    const checked = await validateSchema<AnySchema>(schema, { to: 'a@b.co', copies: '2' }, context)

    expect(checked).toStrictEqual({ to: 'a@b.co', copies: 2 })
  })

  test.each(Object.entries(schemas))('throws the issues of a %s schema', async (_name, schema) => {
    const error = await caught(() =>
      validateSchema<AnySchema>(schema, { to: 'nobody', copies: 1 }, context),
    )

    expect(error).toMatchObject({ kind: 'mail.send', phase: 'payload', status: 422 })
    expect(error.issues).toHaveLength(1)
    expect(error.message).toMatch(/^The payload of mail\.send is invalid: to: /u)
  })

  test('accepts a synchronous and an asynchronous schema', async () => {
    const issues = [{ message: 'no' }]

    await expect(
      validateSchema(
        schemaOf((value) => ({ value })),
        1,
        context,
      ),
    ).resolves.toBe(1)
    await expect(
      validateSchema(
        schemaOf(async (value) => ({ value })),
        2,
        context,
      ),
    ).resolves.toBe(2)
    await expect(
      validateSchema(
        schemaOf(() => ({ issues })),
        1,
        context,
      ),
    ).rejects.toMatchObject({
      issues,
    })
    await expect(
      validateSchema(
        schemaOf(async () => ({ issues })),
        1,
        context,
      ),
    ).rejects.toMatchObject({ issues })
  })

  test('unchecked lets everything through untouched', async () => {
    const value = { anything: Symbol('kept') }

    await expect(validateSchema(unchecked<object>(), value, context)).resolves.toBe(value)
    expect(unchecked()['~standard']).toMatchObject({ version: 1, vendor: 'adonis-outbox' })
  })
})

describe('recording a payload', () => {
  const registry = defineTasks()({
    'zod.send': { internal: true, payload: schemas.zod, handler: async () => taskDone() },
    'vine.send': { internal: true, payload: schemas.vine, handler: async () => taskDone() },
    'free.send': {
      internal: true,
      payload: unchecked<{ to: string }>(),
      handler: async () => taskDone(),
    },
    'bare.send': { internal: true, handler: async () => taskDone() },
  })

  const base = { key: '1', createdBy: 'test' }

  test('stores the output, with coercions and defaults applied', async () => {
    const { adapter, service } = outbox(registry)

    await service.recordMany([
      { ...base, kind: 'zod.send', payload: { to: 'a@b.co', copies: '3' } },
      { ...base, kind: 'vine.send', payload: { to: 'a@b.co', copies: '2' } },
      { ...base, key: '2', kind: 'zod.send', payload: { to: 'a@b.co' } },
      { ...base, kind: 'free.send', payload: { to: 'anyone' } },
      { ...base, kind: 'bare.send' },
    ])

    // Stored in the order of their identity, whatever the order they were given in.
    expect(adapter.tasks().map((task) => [task.kind, task.payload])).toStrictEqual([
      ['bare.send', {}],
      ['free.send', { to: 'anyone' }],
      ['vine.send', { to: 'a@b.co', copies: 2 }],
      ['zod.send', { to: 'a@b.co', copies: 3 }],
      ['zod.send', { to: 'a@b.co', copies: 1 }],
    ])
  })

  test.each(['zod.send', 'vine.send'] as const)(
    'refuses an invalid %s before any query, leaving the transaction usable',
    async (kind) => {
      const { adapter, service } = outbox(registry)

      await adapter.transaction(async (tx) => {
        await expect(
          service.recordIn(tx, { ...base, kind, payload: { to: 'nobody', copies: 1 } }),
        ).rejects.toBeInstanceOf(OutboxValidationError)

        await service.recordIn(tx, { ...base, kind, payload: { to: 'a@b.co', copies: 1 } })
      })

      expect(adapter.tasks()).toHaveLength(1)
    },
  )

  test('records nothing of a batch when one payload is invalid', async () => {
    const { adapter, service } = outbox(registry)

    await expect(
      service.recordMany([
        { ...base, kind: 'bare.send' },
        { ...base, kind: 'zod.send', payload: { to: 'nobody' } },
      ]),
    ).rejects.toBeInstanceOf(OutboxValidationError)
    expect(adapter.tasks()).toHaveLength(0)
  })

  test('refuses a payload that is not an object', async () => {
    const { service } = outbox(
      defineTasks()({
        list: { internal: true, payload: unchecked<string[]>(), handler: async () => taskDone() },
      }),
    )

    await expect(service.record({ ...base, kind: 'list', payload: ['a'] })).rejects.toThrow(
      'must be an object',
    )
  })

  test('refuses a schema that could not read its own output back', async () => {
    const { adapter, service } = outbox(
      defineTasks()({
        strict: {
          internal: true,
          payload: z.object({ at: z.date() }),
          handler: async () => taskDone(),
        },
        coerced: {
          internal: true,
          payload: z.object({ at: z.coerce.date<Date>() }),
          handler: async () => taskDone(),
        },
      }),
    )

    const at = new Date('2026-01-01T00:00:00Z')
    const error = await caught(() => service.record({ ...base, kind: 'strict', payload: { at } }))

    expect(error.message).toContain('refuses its own output once stored as JSON')

    await service.record({ ...base, kind: 'coerced', payload: { at } })

    expect(adapter.tasks()).toHaveLength(1)
  })

  test('refuses a schema that changes its own output when it reads it back', async () => {
    const { adapter, service } = outbox(
      defineTasks()({
        cents: {
          internal: true,
          payload: z.object({ amount: z.number().transform((euros) => euros * 100) }),
          handler: async () => taskDone(),
        },
        trimmed: {
          internal: true,
          payload: z.object({ name: z.string().trim(), note: z.string().optional() }),
          handler: async () => taskDone(),
        },
      }),
    )

    const error = await caught(() =>
      service.record({ ...base, kind: 'cents', payload: { amount: 5 } }),
    )

    expect(error.message).toContain('changes its own output')

    await service.record({
      ...base,
      kind: 'trimmed',
      payload: { note: undefined, name: ' Ada ' },
    })

    expect(adapter.tasks().map((task) => task.payload)).toStrictEqual([{ name: 'Ada' }])
  })

  test.each([
    ['a null byte', { deep: [{ text: 'a\0b' }] }],
    ['a null byte in a key', { 'a\0b': 1 }],
    ['half of a surrogate pair', { text: '\uD800' }],
    ['a BigInt', { count: 1n }],
  ])('refuses %s, which Postgres could not store', async (_name, payload) => {
    const { adapter, service } = outbox(registry)

    await expect(service.record({ ...base, kind: 'bare.send', payload })).rejects.toBeInstanceOf(
      OutboxValidationError,
    )
    expect(adapter.tasks()).toHaveLength(0)
  })
})

test('stores a text that only looks like an escaped null byte', async () => {
  const { service, only } = outbox({
    mail: defineTask({ internal: true, handler: async () => taskDone() }),
  })

  const payload = { text: String.raw`C:\\u0000 and \ud800`, emoji: '😀' }

  await service.record({ kind: 'mail', key: '1', createdBy: 'test', payload })

  expect(only().payload).toStrictEqual(payload)
})

describe('reading a stored payload', () => {
  const markerKeys = ['accepted', 'writeStarted', 'refused']
  const markers = { accepted: true, writeStarted: '2026-01-01' }

  const read = (schema: AnySchema, payload: Record<string, unknown>) =>
    readPayload({ kind: 'mail.send', schema, payload, markerKeys })

  test.each([
    ['a zod schema that drops unknown keys', z.object({ to: z.string() })],
    ['a zod schema that refuses unknown keys', z.strictObject({ to: z.string() })],
    ['a vine schema', vine.create({ to: vine.string() })],
    ['unchecked', unchecked<object>()],
  ])('keeps the markers beside %s', async (_name, schema) => {
    await expect(read(schema, { to: 'a', ...markers })).resolves.toStrictEqual({
      to: 'a',
      ...markers,
    })
  })

  test('gives a schema the markers it declares itself', async () => {
    const schema = z.strictObject({ to: z.string(), accepted: z.boolean() })

    await expect(read(schema, { to: 'a', accepted: true })).resolves.toStrictEqual({
      to: 'a',
      accepted: true,
    })
  })

  test('still refuses what the schema refuses', async () => {
    const schema = z.strictObject({ to: z.string() })

    await expect(read(schema, { to: 1, ...markers })).rejects.toThrow('to: ')
    await expect(read(schema, { to: 'a', extra: 1 })).rejects.toBeInstanceOf(OutboxValidationError)
  })

  test('reads a payload left out as the schema wants it', async () => {
    const optional = z.object({ to: z.string() }).optional()

    await expect(read(optional, {})).resolves.toBeUndefined()
    await expect(read(z.object({ n: z.number().default(1) }), {})).resolves.toStrictEqual({ n: 1 })
  })
})

describe('running a task with schemas', () => {
  test.each(Object.entries(schemas))(
    'gives the handler the output of a %s schema and its markers',
    async (_name, payload) => {
      const seen: unknown[] = []

      const { service, worker, only } = outbox({
        send: defineTask({
          internal: true,
          payload,
          handler: async (task) => {
            seen.push(task.payload)

            return taskDone()
          },
        }),
      })

      const { id } = await service.record({
        key: '1',
        createdBy: 'test',
        kind: 'send',
        payload: { to: 'a@b.co', copies: '2' },
      })

      await service.accept(id)
      await worker.processDue()

      expect(only().state).toBe('DONE')
      expect(seen).toStrictEqual([{ to: 'a@b.co', copies: 2, accepted: true }])
    },
  )

  test('revives what JSON flattened', async () => {
    let year = 0

    const { service, worker } = outbox({
      read: defineTask({
        internal: true,
        payload: z.object({ at: z.coerce.date<Date>() }),
        handler: async (task) => {
          year = task.payload.at.getUTCFullYear()

          return taskDone()
        },
      }),
    })

    await service.record({
      kind: 'read',
      key: '1',
      createdBy: 'test',
      payload: { at: new Date('2026-01-01T00:00:00Z') },
    })
    await worker.processDue()

    expect(year).toBe(2026)
  })

  test('fails a task whose stored payload no longer fits, without running it', async () => {
    let runs = 0

    const handler = async () => {
      runs += 1

      return taskDone()
    }

    const before = outbox({ send: defineTask({ internal: true, handler }) })

    await before.service.record({ kind: 'send', key: '1', createdBy: 'test', payload: { v: 1 } })

    const after = outbox(
      { send: defineTask({ internal: true, payload: schemas.zod, handler }) },
      { adapter: before.adapter },
    )

    await after.worker.processDue()

    expect(runs).toBe(0)
    expect(after.only()).toMatchObject({ state: 'FAILED', code: 'INVALID_PAYLOAD' })
    expect(after.adapter.attempts()[0]?.error).toContain('to: ')
  })

  test.each([
    ['zod', z.object({ sent: z.coerce.number() })],
    ['vine', vine.create({ sent: vine.number() })],
  ])('stores the output of a %s result', async (_name, result) => {
    const { adapter, service, worker, only } = outbox({
      send: defineTask({
        internal: true,
        result,
        handler: async () => taskDone({ sent: '2' }),
      }),
    })

    await service.record({ kind: 'send', key: '1', createdBy: 'test' })
    await worker.processDue()

    expect(only()).toMatchObject({ state: 'DONE', result: { sent: 2 } })
    expect(adapter.attempts()[0]?.result).toStrictEqual({ sent: 2 })
  })

  test('fails a task whose result is refused, so its work is not done twice', async () => {
    const { service, worker, only } = outbox({
      send: defineTask({
        internal: true,
        result: z.object({ sent: z.number().min(1) }),
        handler: async () => taskDone({ sent: 0 }),
      }),
    })

    await service.record({ kind: 'send', key: '1', createdBy: 'test' })
    await worker.processDue()

    expect(only()).toMatchObject({ state: 'FAILED', code: 'INVALID_RESULT', result: null })
  })

  const circular: Record<string, unknown> = {}

  circular.self = circular

  test.each([
    ['a BigInt', { count: 1n }],
    ['a circular object', circular],
    ['a null byte', { text: 'a\0b' }],
  ])('fails a task whose result holds %s, instead of leaving it running', async (_name, result) => {
    const { adapter, service, worker, only } = outbox({
      send: defineTask({ internal: true, handler: async () => taskDone(result) }),
    })

    await service.record({ kind: 'send', key: '1', createdBy: 'test' })
    await worker.processDue()

    expect(only()).toMatchObject({ state: 'FAILED', code: 'INVALID_RESULT', result: null })
    expect(adapter.attempts()).toMatchObject([{ outcome: 'FAIL', code: 'INVALID_RESULT' }])
  })

  test('retries a validation error the handler itself ran into', async () => {
    const { service, worker, only } = outbox({
      send: defineTask({
        internal: true,
        handler: async () => {
          await validateSchema(schemas.zod, {}, context)

          return taskDone()
        },
      }),
    })

    await service.record({ kind: 'send', key: '1', createdBy: 'test' })
    await worker.processDue()

    expect(only()).toMatchObject({ state: 'QUEUED', code: 'UNEXPECTED_ERROR', attempts: 1 })
  })
})
