import { readFile } from 'node:fs/promises'
import { expect, test } from 'vite-plus/test'
import * as constants from '../src/constants.js'
import * as core from '../src/index.js'

test('exposes the package entry point', () => {
  expect(core).toMatchObject({
    OutboxService: expect.any(Function),
    OutboxWorker: expect.any(Function),
    OutboxFence: expect.any(Function),
    OutboxOverview: expect.any(Function),
    OutboxInbox: expect.any(Function),
    DeliveryRunner: expect.any(Function),
    createMemoryAdapter: expect.any(Function),
    createMemoryDeliveryStore: expect.any(Function),
    createMemoryInboxStore: expect.any(Function),
    OutboxSwitches: expect.any(Function),
    defineSwitches: expect.any(Function),
    createMemorySwitchStore: expect.any(Function),
    createStaticSwitchStore: expect.any(Function),
    createEnvSwitchStore: expect.any(Function),
    isWritableSwitchStore: expect.any(Function),
  })
})

test('the constants have an entry of their own, which a browser can load', async () => {
  const source = await readFile(new URL('../src/constants.ts', import.meta.url), 'utf-8')

  expect(core).toMatchObject(constants)
  // Whatever it imported would come along, `node:` modules included.
  expect(source).not.toMatch(/^import\b|^export .*\bfrom\b|\bimport\(|\brequire\(/mu)
})

test('ships its timings as defaults', () => {
  expect(core.DEFAULT_OUTBOX_OPTIONS).toMatchObject({
    pollIntervalMs: 1000,
    notifyChannel: 'adonis_outbox_tasks',
    listenApplicationName: 'adonis-outbox-listen',
    listenConnectTimeoutMs: 5000,
    listenCloseWaitMs: 1000,
    listenRetryInitialMs: 500,
    listenRetryMaxMs: 10_000,
    concurrency: 4,
    leaseMs: 120_000,
    heartbeatMs: 30_000,
    fenceMarginMs: 5000,
    switchCacheMs: 5000,
    switchReadTimeoutMs: 2000,
    switchOnError: 'hold',
    workerPresenceMs: 15_000,
    backlogSampleMs: 30_000,
    workerStaleMs: 60_000,
    workerRetentionMs: 86_400_000,
    standingRetryCapMs: 3_600_000,
    retryJitter: 0,
    settledRetentionMs: 30 * 86_400_000,
    failedRetentionMs: 180 * 86_400_000,
    purgeBatchSize: 1000,
    errorMaxLength: 500,
    reconcileBatchSize: 500,
    recordBatchSize: 500,
    lateAfterMs: 300_000,
    historyLimit: 50,
    deliveryClaimLeaseMs: 120_000,
    deliveryConcurrency: 4,
  })
})

test('keeps a default whose override is undefined', () => {
  const options = core.resolveOutboxOptions({ leaseMs: undefined, concurrency: 9 })

  expect(options.leaseMs).toBe(120_000)
  expect(options.concurrency).toBe(9)
})
