/**
 * The whole life of an outbox task on a real Postgres, in one script:
 *
 *   bun run db:up
 *   bun playground/basic/src/main.ts
 *
 * Each step asserts what it prints, so the script fails when the outbox does not hold its promises.
 */
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  OutboxOverview,
  OutboxService,
  OutboxSwitches,
  OutboxWorker,
  SWITCHES_NOTIFY_PAYLOAD,
} from 'adonis-outbox/core'
import { createDrizzleAdapter, createDrizzleSwitchStore } from 'adonis-outbox/drizzle'
import { eq } from 'drizzle-orm'
import { DATABASE_URL, DEMO_SCHEMA, openDatabase } from './database.js'
import type { Transaction } from './database.js'
import { orders, outboxSchema, tasks } from './schema.js'
import { appSwitches, createTasks } from './tasks.js'

const TIMEOUT_MS = 8000

/** Longer than any wait below: a task that starts sooner was announced by NOTIFY, not polled. */
const POLL_INTERVAL_MS = 10_000

const MISTYPED_EMAIL = 'grcae@example.com'
const CORRECTED_EMAIL = 'grace@example.com'

const print = (line = '') => process.stdout.write(`${line}\n`)
const step = (title: string) => print(`\n${title}`)
const detail = (label: string, value: string | number) => print(`  ${label.padEnd(22)} ${value}`)

const until = async (what: string, condition: () => boolean | Promise<boolean>) => {
  const deadline = Date.now() + TIMEOUT_MS

  while (!(await condition())) {
    assert.ok(Date.now() < deadline, `Timed out waiting for ${what}.`)
    await sleep(5)
  }
}

const { close, db, pool } = await openDatabase()

// The mail provider of the example. It is slow for one address, to record again during that send.
const sentTo: string[] = []
const slowSend = Promise.withResolvers<'released'>()

const registry = createTasks({
  db,
  sendEmail: async ({ subject, to }) => {
    sentTo.push(to)
    detail('email sent', `${to} (${subject})`)

    if (to === MISTYPED_EMAIL) {
      await slowSend.promise
    }
  },
})

const adapter = createDrizzleAdapter({ db, schema: outboxSchema })

// What an operator says of a switch is kept in a table: every process of the application reads it.
const switches = new OutboxSwitches({
  ...appSwitches,
  registry,
  store: createDrizzleSwitchStore({ db, schema: outboxSchema }),
  // Workers read the switches again as soon as one changes, not once their cache is old.
  notify: () => adapter.notify(DEMO_SCHEMA, undefined, SWITCHES_NOTIFY_PAYLOAD),
})

const config = {
  registry,
  adapter,
  switches,
  options: {
    // Channels are shared by the whole database, so the example listens on its own.
    notifyChannel: DEMO_SCHEMA,
    pollIntervalMs: POLL_INTERVAL_MS,
    // A worker looks for tasks again as soon as a full worker frees a slot.
    concurrency: 1,
  },
}

const outbox = new OutboxService(config)
const overview = new OutboxOverview(config)
const worker = new OutboxWorker({ ...config, listenUrl: DATABASE_URL })

const recordConfirmation = (tx: Transaction, order: { id: string; orgId: string; email: string }) =>
  outbox.recordIn(tx, {
    kind: 'order.confirm',
    key: order.id,
    payload: { orderId: order.id, email: order.email },
    subject: { type: 'order', id: order.id },
    orgId: order.orgId,
    createdBy: 'playground',
  })

/** The order and its confirmation are written by the same transaction: both exist, or neither. */
const placeOrder = async (tx: Transaction, input: { email: string; totalCents: number }) => {
  const [order] = await tx
    .insert(orders)
    .values({ ...input, orgId: 'acme' })
    .returning()

  assert.ok(order)

  return { order, task: await recordConfirmation(tx, order) }
}

const isDone = async (taskId: string) => {
  const task = await outbox.getTask(taskId)

  return task.state === 'DONE'
}

const isListening = async () => {
  const { rowCount } = await pool.query(
    `select 1 from pg_stat_activity where datname = current_database() and state = 'idle' and query = $1`,
    [`listen "${DEMO_SCHEMA}"`],
  )

  return rowCount === 1
}

const showAtomicRecord = async () => {
  step('1. Record an order and its task in one transaction')

  const { task } = await db.transaction((tx) =>
    placeOrder(tx, { email: 'ada@example.com', totalCents: 4200 }),
  )

  assert.equal(task.created, true)
  assert.equal(task.state, 'QUEUED')
  detail('committed', `1 order, 1 ${task.kind} task (${task.state})`)

  return task.id
}

const showRollback = async () => {
  step('2. Roll a transaction back')

  const declined = new Error('Card declined')

  await assert.rejects(
    db.transaction(async (tx) => {
      await placeOrder(tx, { email: 'bob@example.com', totalCents: 9900 })

      throw declined
    }),
    declined,
  )

  const counts = { orders: await db.$count(orders), tasks: await db.$count(tasks) }

  assert.deepEqual(counts, { orders: 1, tasks: 1 })
  detail('after the rollback', `still ${counts.orders} order and ${counts.tasks} task`)
}

const showWorker = async (taskId: string) => {
  step('3. Start a worker on LISTEN/NOTIFY')
  worker.start()

  await until('the first task', () => isDone(taskId))
  await until('LISTEN', isListening)
  detail('worker', `listening on "${DEMO_SCHEMA}", polls every ${POLL_INTERVAL_MS / 1000} s`)
}

const showCoalescing = async () => {
  step('4. Record the same work again while it runs')

  const { order, task } = await db.transaction((tx) =>
    placeOrder(tx, { email: MISTYPED_EMAIL, totalCents: 1550 }),
  )

  const committedAt = performance.now()

  await until('NOTIFY', () => sentTo.includes(MISTYPED_EMAIL))
  detail('started by NOTIFY', `${Math.round(performance.now() - committedAt)} ms after the commit`)

  // The first run is still sending when the customer corrects the address.
  const merged = await db.transaction(async (tx) => {
    await tx.update(orders).set({ email: CORRECTED_EMAIL }).where(eq(orders.id, order.id))

    return await recordConfirmation(tx, { ...order, email: CORRECTED_EMAIL })
  })

  assert.deepEqual(merged, { ...task, state: 'RUNNING', dirty: true, created: false })
  detail('recorded again', `same task, ${merged.state}, dirty = ${merged.dirty}`)

  slowSend.resolve('released')
  await until('the second run', () => isDone(task.id))

  const { dirty, result, runs } = await outbox.getTask(task.id)

  assert.deepEqual(
    { dirty, result, runs },
    { dirty: false, result: { sentTo: CORRECTED_EMAIL }, runs: 2 },
  )
  detail('settled', `DONE after ${runs} runs, dirty = ${dirty}`)
}

const showOverview = async () => {
  step('5. Read the queue with OutboxOverview')

  const { clocks, kinds, totals } = await overview.overview()

  assert.deepEqual(totals, {
    running: 0,
    queued: 0,
    waiting: 0,
    held: 0,
    failed: 0,
    succeededLastDay: 3,
    failedLastDay: 0,
  })

  for (const [name, total] of Object.entries(totals)) {
    detail(name, total)
  }

  for (const kind of kinds) {
    const guard = kind.switch ? `switch ${kind.switch} is ${kind.switchEnabled ? 'on' : 'off'}` : ''

    detail(kind.kind, guard || 'internal, no switch')
  }

  for (const clock of clocks) {
    assert.ok(clock.task)
    detail('next clock run', `${clock.kind} at ${clock.task.runAt.toISOString()}`)
  }
}

const showSwitches = async () => {
  step('6. Hold the e-mails with a switch, then let them go')

  const disabled = await switches.disable('emails', {
    reason: 'Mail provider outage',
    actorId: 'playground',
  })

  assert.equal(disabled.state, 'disabled')
  detail('disabled', `${disabled.key}: "${disabled.reason}" by ${disabled.actorId}`)

  const { task } = await db.transaction((tx) =>
    placeOrder(tx, { email: 'alan@example.com', totalCents: 2500 }),
  )

  // Reads the switches afresh and claims what is due: the task is due, but its switch holds it.
  assert.equal(await worker.processDue(), 0)

  const held = await outbox.getTask(task.id)

  assert.deepEqual({ state: held.state, runs: held.runs }, { state: 'QUEUED', runs: 0 })

  const report = await overview.overview()
  const emails = report.switches.find((status) => status.key === 'emails')

  assert.ok(emails)
  assert.deepEqual(
    { state: emails.state, held: emails.held, kinds: emails.kinds, total: report.totals.held },
    { state: 'disabled', held: 1, kinds: ['order.confirm'], total: 1 },
  )
  detail('overview.switches', `${emails.key} ${emails.state}, holds ${emails.held} task`)

  const enabledAt = performance.now()

  const enabled = await switches.enable('emails', {
    reason: 'Mail provider is back',
    actorId: 'playground',
  })

  assert.equal(enabled.state, 'enabled')
  await until('the held task', () => isDone(task.id))
  detail('enabled', `held task sent ${Math.round(performance.now() - enabledAt)} ms later`)

  const after = await overview.overview()

  assert.deepEqual(
    after.switches.map((status) => [status.key, status.state, status.held]),
    [['emails', 'enabled', 0]],
  )
}

try {
  const firstTaskId = await showAtomicRecord()

  await showRollback()
  await showWorker(firstTaskId)
  await showCoalescing()
  await showOverview()
  await showSwitches()

  assert.deepEqual(sentTo, ['ada@example.com', MISTYPED_EMAIL, CORRECTED_EMAIL, 'alan@example.com'])
} finally {
  // A step that failed must not leave the worker waiting for the slow send.
  slowSend.resolve('released')
  await worker.stop()
  await close()
}

step(`Done: worker stopped, schema "${DEMO_SCHEMA}" dropped.`)
