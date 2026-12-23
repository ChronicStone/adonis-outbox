import { defineTasks } from '@adonis-outbox/core'
import type { MemoryTransaction } from '@adonis-outbox/core'
import vine from '@vinejs/vine'
import { z } from 'zod'
import { lazyHandler } from '../../../src/lazy_handler.js'
import { switches } from './switches.js'

export interface ExtraColumns {
  accountId: string | null
}

export const tasks = defineTasks<typeof switches, MemoryTransaction, ExtraColumns>(switches)({
  'mail.send': {
    switch: 'mailer',
    payload: vine.create({ to: vine.string().email(), copies: vine.number().optional() }),
    result: z.object({ messageId: z.string() }),
    handler: lazyHandler(() => import('./send_mail.js')),
  },
  'report.build': {
    switch: false,
    payload: z.object({ day: z.coerce.date() }),
    handler: lazyHandler(() => import('./build_report.js')),
  },
})
