/** The glimpses of code on the landing page. A build module highlights them with Shiki. */
export interface Snippet {
  code: string
  /** Identifiers underlined wherever they appear. */
  underline?: string[]
}

const RECORD = (tx: string) => `
  await outbox.recordIn(${tx}, {
    kind: 'invoice.send',
    key: invoice.id,
    payload: { invoiceId: invoice.id },
    createdBy: user.id,
  })
})`

export const snippets = {
  drizzle: {
    underline: ['tx'],
    code: `await db.transaction(async (tx) => {
  const [invoice] = await tx.insert(invoices).values(draft).returning()
${RECORD('tx')}`,
  },
  lucid: {
    underline: ['trx'],
    code: `await db.transaction(async (trx) => {
  const invoice = await Invoice.create(draft, { client: trx })
${RECORD('trx')}`,
  },
  define: {
    code: `export const tasks = defineTasks<'mailer'>()({
  'invoice.send': {
    switch: 'mailer',
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    result: z.object({ messageId: z.string() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
})`,
  },
  handle: {
    code: `@inject()
export default class SendInvoice implements TaskHandlerOf<'invoice.send'> {
  constructor(private readonly mailer: InvoiceMailer) {}

  async run(task: OutboxTaskOf<'invoice.send'>, { fence }: TaskRunContext) {
    await fence()
    const messageId = await this.mailer.send(task.payload.invoiceId)
    return taskDone({ messageId })
  }
}`,
  },
  extend: {
    code: `export const outboxSchema = createOutboxSchema({
  extraTaskColumns: {
    accountId: uuid().references(() => accounts.id),
  },
})

// app/services/create_invoice.ts
await outbox.recordIn(tx, { ...task, accountId: invoice.accountId })`,
  },
  fence: {
    code: `await fence()
await this.mailer.send(invoiceId, pdf)`,
  },
  delivery: {
    code: `new DeliveryRunner({
  name: 'invoice.send',
  store,
  mayHaveLeft: (err) => !(err instanceof MailRefusedError),
})`,
  },
  inbox: {
    code: `await outboxInbox.processInTransaction(tx, {
  consumer: 'stripe',
  messageId: event.id,
  run: () => markPaid(tx, event),
})`,
  },
  wait: {
    code: `return taskWait({
  reason: 'BANK_PENDING',
  until: tomorrow,
})`,
  },
  requeue: {
    code: `await outbox.requeue({
  taskId,
  actorId,
  reason: 'Provider is back',
})`,
  },
} satisfies Record<string, Snippet>

export type SnippetName = keyof typeof snippets
