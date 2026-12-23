import { expect, test } from 'vite-plus/test'
import * as lucid from '../src/index.js'

test('exposes the package entry point', () => {
  expect(Object.keys(lucid).toSorted()).toStrictEqual([
    'createLucidAdapter',
    'createLucidDeliveryStore',
    'createLucidInboxStore',
    'createLucidSwitchStore',
    'createOutboxSwitchTable',
    'createOutboxTables',
    'dropOutboxSwitchTable',
    'dropOutboxTables',
    'generateOutboxSql',
    'generateOutboxSwitchSql',
  ])
})
