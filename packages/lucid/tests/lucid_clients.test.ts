import { defineTasks, OutboxService, taskDone } from '@adonis-outbox/core'
import type { Knex } from 'knex'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test'
import { createLucidAdapter, createOutboxTables } from '../src/index.js'
import { FakeLucidDatabase, FakeTransactionClient, testDatabase } from './support.js'

const { close, db, open, schemaName } = testDatabase()
const lucid = new FakeLucidDatabase(db)

const registry = defineTasks()({
  mail: { internal: true, handler: async () => taskDone() },
})

const record = (key: string) => ({ kind: 'mail' as const, key, createdBy: 'test' })

const keys = async () => {
  const { rows } = await db.raw('select key from ??.outbox_task order by key', [schemaName])

  return rows.map((row: { key: string }) => row.key)
}

beforeAll(async () => {
  await open()
  await createOutboxTables(lucid, { schemaName })
})

beforeEach(async () => {
  await db.raw('truncate ??.outbox_task cascade', [schemaName])
})

afterAll(close)

describe('the clients an application may hold', () => {
  it.each([
    ['a Knex instance', db],
    ['the Lucid database', lucid],
    ['a Lucid connection', lucid.connection('reporting')],
  ])('%s records, reads and rolls back', async (_name, client) => {
    const adapter = createLucidAdapter({ db: client, schemaName })
    const service = new OutboxService({ registry, adapter })
    const { id } = await service.record(record('kept'))

    expect(await service.getTask(id)).toMatchObject({ key: 'kept' })

    await expect(
      adapter.transaction(async (tx) => {
        await service.recordIn(tx, record('lost'))
        throw new Error('rolled back')
      }),
    ).rejects.toThrow('rolled back')
    expect(await keys()).toStrictEqual(['kept'])
  })

  it('gives handlers and hooks the transaction of the client', async () => {
    const withLucid = createLucidAdapter({ db: lucid, schemaName })
    const withKnex = createLucidAdapter({ db, schemaName })

    await withLucid.transaction(async (tx) => {
      expect(tx).toBeInstanceOf(FakeTransactionClient)
      expect(tx.knexClient.isTransaction).toBeTruthy()
    })
    await withKnex.transaction(async (tx) => {
      expect(tx.isTransaction).toBeTruthy()
    })
  })

  it('takes a Lucid or a Knex transaction, whichever client the adapter has', async () => {
    const adapter = createLucidAdapter<FakeTransactionClient | Knex.Transaction>({
      db: lucid,
      schemaName,
    })

    const service = new OutboxService({ registry, adapter })

    await lucid.transaction((tx) => service.recordIn(tx, record('lucid')))
    await db.transaction((trx) => service.recordIn(trx, record('knex')))

    await expect(
      lucid.transaction(async (tx) => {
        await service.recordIn(tx.knexClient, record('lost'))
        throw new Error('rolled back')
      }),
    ).rejects.toThrow('rolled back')

    expect(await keys()).toStrictEqual(['knex', 'lucid'])
  })

  it('keeps a nested Lucid transaction inside its parent', async () => {
    const adapter = createLucidAdapter({ db: lucid, schemaName })
    const service = new OutboxService({ registry, adapter })

    await lucid.transaction(async (tx) => {
      await service.recordIn(tx, record('outer'))

      await expect(
        tx.transaction(async (nested) => {
          await service.recordIn(nested, record('inner'))
          throw new Error('rolled back')
        }),
      ).rejects.toThrow('rolled back')
    })

    expect(await keys()).toStrictEqual(['outer'])
  })

  it('connects only when a statement runs, since Lucid boots after the config is read', async () => {
    const lazy = new FakeLucidDatabase(db)
    const adapter = createLucidAdapter({ db: lazy, schemaName })

    expect(lazy.connected).toStrictEqual([])

    await adapter.countByKind({ now: new Date() })

    expect(lazy.connected).toStrictEqual(['primary'])
  })
})
