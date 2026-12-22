import { defineTasks, OutboxService, taskDone } from '@adonis-outbox/core'
import type { DeliveryStore, OutboxAdapter } from '@adonis-outbox/core'
import type { Knex } from 'knex'
import { describe, expectTypeOf, it } from 'vite-plus/test'
import { createLucidAdapter, createLucidDeliveryStore } from '../src/index.js'
import type {
  LucidDatabaseLike,
  LucidQueryClientLike,
  LucidTransactionLike,
  SqlTypeValue,
  TransactionOf,
} from '../src/index.js'
import type { FakeLucidDatabase, FakeTransactionClient } from './support.js'

declare const db: Knex
declare const lucid: FakeLucidDatabase

/** The overloads of `Database` in `@adonisjs/lucid`: the one with a callback comes first. */
interface OverloadedLucid {
  connection: () => { getWriteClient: () => Knex; transaction: OverloadedLucid['transaction'] }
  transaction: {
    <T>(
      callback: (trx: FakeTransactionClient) => Promise<T>,
      options?: { readOnly?: boolean },
    ): Promise<T>
    (options?: { readOnly?: boolean }): Promise<FakeTransactionClient>
  }
}

const registry = defineTasks()({ mail: { internal: true, handler: async () => taskDone() } })

/** Only compiled: these clients do not exist at run time. */
const build = () => {
  const adapter = createLucidAdapter({
    db,
    extraTaskColumns: [
      { name: 'account_id', sqlType: 'uuid references account (id)' },
      { name: 'priority', sqlType: 'integer', nullable: false, defaultSql: '0' },
      { name: 'region', sqlType: 'varchar(20)', nullable: false },
    ],
    conflictMergeColumns: ['accountId'],
    filterColumns: { accountIds: 'accountId' },
  })

  return { adapter, service: new OutboxService({ registry, adapter }) }
}

type Built = ReturnType<typeof build>

type Row = Awaited<ReturnType<Built['service']['getTask']>>

const store = () => createLucidDeliveryStore({ db: lucid, deliveries: { table: 'email_delivery' } })

const record = async ({ service }: Built) => {
  const base = { kind: 'mail', key: '1', createdBy: 'test' } as const

  await service.record({ ...base, region: 'eu' })
  await service.record({ ...base, region: 'eu', accountId: null, priority: 1 })
  // @ts-expect-error -- `region` has no default
  await service.record(base)
  // @ts-expect-error -- a priority is a number
  await service.record({ ...base, region: 'eu', priority: 'high' })
}

const release = async ({ service }: Built) => {
  await service.release({ kind: 'mail', extraFilters: { accountIds: ['a'], priority: 1 } })
  // @ts-expect-error -- not a filter
  await service.release({ kind: 'mail', extraFilters: { accounts: ['a'] } })
  // @ts-expect-error -- an account id is a string
  await service.release({ kind: 'mail', extraFilters: { accountIds: [1] } })
}

describe('the transaction', () => {
  it('is the one of the client', () => {
    expectTypeOf<TransactionOf<Knex>>().toEqualTypeOf<Knex.Transaction>()
    expectTypeOf<TransactionOf<FakeLucidDatabase>>().toEqualTypeOf<FakeTransactionClient>()
    expectTypeOf<TransactionOf<OverloadedLucid>>().toEqualTypeOf<FakeTransactionClient>()
    expectTypeOf<Parameters<Built['service']['recordIn']>[0]>().toEqualTypeOf<Knex.Transaction>()
  })

  it('types the delivery store too', () => {
    expectTypeOf<ReturnType<typeof store>>().toEqualTypeOf<DeliveryStore<FakeTransactionClient>>()
  })

  it('accepts the clients of Lucid', () => {
    expectTypeOf<OverloadedLucid>().toExtend<LucidDatabaseLike>()
    expectTypeOf<ReturnType<OverloadedLucid['connection']>>().toExtend<LucidQueryClientLike>()
    expectTypeOf<FakeTransactionClient>().toExtend<LucidTransactionLike>()
  })
})

describe('the extra columns', () => {
  it('are on the row', () => {
    expectTypeOf<Row['accountId']>().toEqualTypeOf<string | null>()
    expectTypeOf<Row['priority']>().toEqualTypeOf<number>()
    expectTypeOf<Row['region']>().toEqualTypeOf<string>()
    expectTypeOf<Row['runAt']>().toEqualTypeOf<Date>()
  })

  it('are taken by a record, required only without null and default', () => {
    expectTypeOf(record).returns.resolves.toBeVoid()
  })

  it('filter a release under their own name and the names given to them', () => {
    expectTypeOf(release).returns.resolves.toBeVoid()
  })

  it('must exist to be merged or filtered', () => {
    const columns = [{ name: 'accountId', sqlType: 'uuid' }] as const

    const wrong = () => [
      // @ts-expect-error -- no such column
      createLucidAdapter({ db, extraTaskColumns: columns, conflictMergeColumns: ['acountId'] }),
      // @ts-expect-error -- no such column
      createLucidAdapter({ db, extraTaskColumns: columns, filterColumns: { ids: 'acountId' } }),
    ]

    expectTypeOf(wrong).toBeFunction()
  })

  it('read the Postgres types', () => {
    expectTypeOf<SqlTypeValue<'TIMESTAMP WITH TIME ZONE'>>().toEqualTypeOf<Date>()
    expectTypeOf<SqlTypeValue<'double precision'>>().toEqualTypeOf<number>()
    expectTypeOf<SqlTypeValue<'numeric(10, 2)'>>().toEqualTypeOf<string>()
    expectTypeOf<SqlTypeValue<'text[]'>>().toEqualTypeOf<string[]>()
    expectTypeOf<SqlTypeValue<'jsonb'>>().toBeUnknown()
  })
})

it('takes its types by hand as well', () => {
  interface Input {
    accountId?: string
    region: string
  }

  const adapter = () =>
    createLucidAdapter<Knex.Transaction, Input, { accountIds?: string[] }>({
      db,
      extraTaskColumns: [
        { name: 'accountId', sqlType: 'uuid' },
        { name: 'region', sqlType: 'text', nullable: false },
      ],
      filterColumns: { accountIds: 'accountId' },
    })

  type Explicit = ReturnType<typeof adapter>

  expectTypeOf<Explicit>().toExtend<
    OutboxAdapter<any, Knex.Transaction, Input, { accountIds?: string[] }>
  >()

  type ExplicitRow = NonNullable<Awaited<ReturnType<Explicit['findTask']>>>

  expectTypeOf<ExplicitRow['accountId']>().toEqualTypeOf<string | null>()
  expectTypeOf<ExplicitRow['region']>().toEqualTypeOf<string>()
})
