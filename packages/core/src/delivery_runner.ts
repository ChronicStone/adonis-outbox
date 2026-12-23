import { randomUUID } from 'node:crypto'
import type { DeliveryStore } from './adapter.js'
import {
  DELIVERY_RECIPIENT_STATUSES,
  DELIVERY_STATUSES,
  DELIVERY_UNCERTAIN,
  resolveOutboxOptions,
} from './constants.js'
import type { OutboxOptions } from './constants.js'
import { OutboxError } from './errors.js'
import { taskAgain, taskDone, taskFail, taskRetry, taskSkip, taskWait } from './outcomes.js'
import { resolveTelemetry } from './telemetry.js'
import type { OutboxTelemetry } from './telemetry.js'
import { deliveryRunChannel } from './tracing.js'
import type { DeliveryRunMessage } from './tracing.js'
import type { DeliveryStatus, TaskOutcome } from './types.js'

export interface PreparedDelivery<TTx = unknown, TReceipt = unknown> {
  /** Hands the message to the provider. Null when the person declined it, so nothing left. */
  send: () => Promise<TReceipt | null>
  /**
   * Written with the sent mark, in the same transaction. With `sequentialMessages`, this is where
   * the delivery files whom it reached.
   */
  sent?: (tx: TTx) => Promise<any>
  /** Undoes what preparing changed, once the provider certainly refused the message. */
  refused?: () => Promise<any>
}

export interface DeliveryMessage<TTx = unknown, TReceipt = unknown> {
  /** The recipient row, for a delivery that keeps one for each person. */
  recipientId?: string
  /** Where the message goes: an address, a URL, a phone number. */
  recipient: string
  /** Null when this person no longer qualifies: nothing is sent and the row is skipped. */
  prepare: () => Promise<PreparedDelivery<TTx, TReceipt> | null>
}

export type DeliveryPlan<TTx = unknown, TReceipt = unknown> =
  | { messages: DeliveryMessage<TTx, TReceipt>[] }
  | { skipped: number; reason?: string }

export interface DeliveryCounts {
  sent: number
  failed: number
  skipped: number
  uncertain: number
}

export type DeliveryRun =
  | { claimed: false; uncertain: boolean; waitUntil: Date | null }
  | ({
      claimed: true
      /** Messages this run never tried: its claim ended, or its task was stopped, before their turn. */
      remaining: number
    } & DeliveryCounts)

export interface DeliveryRunInput<TTx = unknown, TReceipt = unknown> {
  id: string
  /** Compared with the planned time. */
  now?: Date
  signal?: AbortSignal
  /**
   * What leaves. For a delivery with a row for each person, `recipientIds` are those still to reach,
   * and every message names its own. Any other delivery is one message at most, unless its runner
   * has `sequentialMessages`: the plan then leaves out whoever an earlier run reached.
   */
  plan: (recipientIds: string[]) => Promise<DeliveryPlan<TTx, TReceipt>>
}

/** A message the provider accepted. */
export interface DeliveryMessageSentEvent<TReceipt = unknown, TDefinition = any> {
  /** The name of the runner. */
  name: string
  deliveryId: string
  /** Null for a delivery that keeps no row for each person. */
  recipientId: string | null
  recipient: string
  receipt: TReceipt
  /** What the runner was made from. Absent when it was given its `store`. */
  definition?: TDefinition
}

/** What the runners of one outbox share. */
export interface DeliveryDefaults<TDefinition = any> {
  /** See `DeliveryRunnerConfig`. */
  mayHaveLeft?: (cause: unknown) => boolean
  /** See `DeliveryRunnerConfig`. */
  onMessageSent?: (event: DeliveryMessageSentEvent<any, TDefinition>) => Promise<void> | void
}

export interface DeliveryRunnerConfig<TTx = unknown, TReceipt = unknown> {
  store: DeliveryStore<TTx>
  /** Names the deliveries in logs and traces, usually their task kind. */
  name?: string
  options?: Partial<OutboxOptions>
  /** Shared with an outbox of any task: a runner has no task of its own. */
  telemetry?: Partial<OutboxTelemetry<any>>
  /**
   * Whether a failed send may still have been accepted. Only an error that proves the message
   * never left may answer false: the message is then sent again. Defaults to always true.
   */
  mayHaveLeft?: (cause: unknown) => boolean
  /**
   * Lets a delivery without a recipient table be several messages, sent one at a time whatever
   * `deliveryConcurrency` says. Each message must file its own progress in `sent`, and `plan` must
   * leave out those already filed: the runner cannot tell them apart, and would send them again.
   *
   * The delivery closes after the last message. One uncertain message does not hold back the ones
   * after it, but the delivery then waits for an operator, even if others were refused.
   *
   * Changes nothing with a recipient table. Defaults to false: such a plan is refused.
   */
  sequentialMessages?: boolean
  /**
   * Files the provider's receipt, right after the send and before the sent mark. When it throws,
   * the message stays uncertain.
   */
  onMessageSent?: (event: DeliveryMessageSentEvent<TReceipt>) => any
}

/** A runner whose store the outbox builds, in its own database, from the definition of a delivery. */
export interface DefinedDeliveryRunnerConfig<
  TDefinition = any,
  TTx = unknown,
  TReceipt = unknown,
> extends Omit<DeliveryRunnerConfig<TTx, TReceipt>, 'onMessageSent' | 'store'> {
  /** The tables and the status names of the delivery, as the driver of the outbox takes them. */
  definition: TDefinition
  /** See `DeliveryRunnerConfig`. */
  onMessageSent?: (event: DeliveryMessageSentEvent<TReceipt, TDefinition>) => any
}

/** What one run holds while it sends: the delivery until `expiresAt`, and whom it still has to reach. */
interface DeliveryClaim {
  id: string
  token: string
  expiresAt: Date
  signal: AbortSignal | undefined
  recipientIds: string[]
  /** Messages that may have left, in this run or an earlier one. Grows as the run goes. */
  uncertain: number
  /** Whether several messages share the mark of the delivery, so none of them closes it. */
  inTurn: boolean
  /** Set once a message sent in turn finds that another run took the delivery over. */
  lost: boolean
}

/** Whether a run must start nothing more. */
const isOver = (claim: DeliveryClaim) =>
  claim.lost || claim.signal?.aborted === true || Date.now() >= claim.expiresAt.getTime()

type MessageOutcome = 'failed' | 'remaining' | 'sent' | 'skipped' | 'uncertain'

/**
 * The one life of a planned message: claimed, marked in flight, sent outside any transaction, then
 * marked sent. The mark comes before the provider's answer, so a message whose answer or record was
 * lost stays uncertain and is never sent again by itself: only an operator's requeue does. How often
 * a refused message is tried again is the task engine's business.
 */
export class DeliveryRunner<TTx = unknown, TReceipt = unknown> {
  private readonly store: DeliveryStore<TTx>
  private readonly name: string
  private readonly options: OutboxOptions
  private readonly telemetry: OutboxTelemetry
  private readonly mayHaveLeft: (cause: unknown) => boolean
  private readonly sequentialMessages: boolean
  private readonly onMessageSent: DeliveryRunnerConfig<TTx, TReceipt>['onMessageSent']

  constructor(config: DeliveryRunnerConfig<TTx, TReceipt>) {
    this.store = config.store
    this.name = config.name ?? 'delivery'
    this.options = resolveOutboxOptions(config.options)
    this.telemetry = resolveTelemetry(config.telemetry)
    this.mayHaveLeft = config.mayHaveLeft ?? (() => true)
    this.sequentialMessages = config.sequentialMessages ?? false
    this.onMessageSent = config.onMessageSent
  }

  /** Sends what is still to send. `deliveryTaskOutcome` turns the answer into a task outcome. */
  async run(input: DeliveryRunInput<TTx, TReceipt>): Promise<DeliveryRun> {
    const message: DeliveryRunMessage = { id: input.id, name: this.name }

    return await deliveryRunChannel.tracePromise(async () => {
      const run = await this.deliverPlan(input)

      message.run = { ...run }

      return run
    }, message)
  }

  /**
   * An operator's requeue: whatever failed or stayed uncertain is planned again from the start. What
   * was sent or skipped, or is being sent now, is left alone.
   */
  async reset(input: { id: string; tx: TTx }): Promise<void> {
    const { id, tx } = input
    const delivery = await this.store.lockDelivery(tx, { id })
    const now = new Date()

    if (
      !delivery ||
      delivery.status === DELIVERY_STATUSES.SENT ||
      delivery.status === DELIVERY_STATUSES.SKIPPED ||
      (delivery.status === DELIVERY_STATUSES.PROCESSING &&
        delivery.claimExpiresAt &&
        delivery.claimExpiresAt > now)
    ) {
      return
    }

    await this.store.updateDelivery(
      {
        id,
        patch: {
          status: DELIVERY_STATUSES.PLANNED,
          attemptCount: 0,
          claimToken: null,
          claimedAt: null,
          claimExpiresAt: null,
          lastError: null,
          updatedAt: now,
        },
      },
      tx,
    )

    if (this.store.hasRecipients) {
      await this.store.updateRecipients(tx, {
        deliveryId: id,
        statuses: [DELIVERY_RECIPIENT_STATUSES.FAILED, DELIVERY_RECIPIENT_STATUSES.PROCESSING],
        patch: {
          status: DELIVERY_RECIPIENT_STATUSES.PENDING,
          attemptCount: 0,
          lastError: null,
          updatedAt: now,
        },
      })
    }
  }

  private async deliverPlan(input: DeliveryRunInput<TTx, TReceipt>): Promise<DeliveryRun> {
    const claimed = await this.claim(input)

    if ('waitUntil' in claimed) {
      return { claimed: false, ...claimed }
    }

    let plan: DeliveryPlan<TTx, TReceipt>

    try {
      plan = await input.plan(claimed.recipientIds)
      this.checkPlan(plan)
    } catch (error) {
      await this.settle(claimed, { failed: 1, remaining: 0, uncertain: claimed.uncertain })

      throw error
    }

    if ('skipped' in plan) {
      await this.skip(claimed, plan.reason)

      return {
        claimed: true,
        failed: 0,
        remaining: 0,
        sent: 0,
        skipped: plan.skipped,
        uncertain: claimed.uncertain,
      }
    }

    claimed.inTurn = !this.store.hasRecipients && plan.messages.length > 1

    const outcomes = await this.deliverAll(claimed, plan.messages)
    const count = (outcome: MessageOutcome) => outcomes.filter((each) => each === outcome).length

    const result = {
      failed: count('failed'),
      remaining: count('remaining'),
      sent: count('sent'),
      skipped: count('skipped'),
      uncertain: claimed.uncertain,
    }

    await this.settle(claimed, result)

    return { claimed: true, ...result }
  }

  /** Refuses, before anything leaves, a plan whose progress the store could not keep. */
  private checkPlan(plan: DeliveryPlan<TTx, TReceipt>) {
    if ('skipped' in plan) {
      return
    }

    if (!this.store.hasRecipients && !this.sequentialMessages && plan.messages.length > 1) {
      throw new OutboxError(
        `A delivery of ${this.name} keeps no row for each person, so it is one message, not ${plan.messages.length}. Set \`sequentialMessages\` if each message files its own progress.`,
        { code: 'E_DELIVERY_INVALID_PLAN' },
      )
    }

    if (this.store.hasRecipients && plan.messages.some((message) => !message.recipientId)) {
      throw new OutboxError(`Every message of ${this.name} needs the \`recipientId\` of its row.`, {
        code: 'E_DELIVERY_INVALID_PLAN',
      })
    }
  }

  private async claim(
    input: Pick<DeliveryRunInput, 'id' | 'now' | 'signal'>,
  ): Promise<DeliveryClaim | { uncertain: boolean; waitUntil: Date | null }> {
    const { id } = input

    return await this.store.transaction(async (tx) => {
      const delivery = await this.store.lockDelivery(tx, { id })
      const now = new Date()

      if (
        !delivery ||
        delivery.status === DELIVERY_STATUSES.SENT ||
        delivery.status === DELIVERY_STATUSES.SKIPPED ||
        // The table plans its deliveries and this one has no date yet.
        delivery.plannedAt === null
      ) {
        return { uncertain: false, waitUntil: null }
      }

      if (delivery.plannedAt && delivery.plannedAt > (input.now ?? now)) {
        return { uncertain: false, waitUntil: delivery.plannedAt }
      }

      if (
        delivery.status === DELIVERY_STATUSES.PROCESSING &&
        delivery.claimExpiresAt &&
        delivery.claimExpiresAt > now
      ) {
        return { uncertain: false, waitUntil: delivery.claimExpiresAt }
      }

      if (!this.store.hasRecipients && delivery.lastError === DELIVERY_UNCERTAIN) {
        await this.store.updateDelivery(
          {
            id,
            patch: {
              status: DELIVERY_STATUSES.FAILED,
              claimToken: null,
              claimedAt: null,
              claimExpiresAt: null,
              updatedAt: now,
            },
          },
          tx,
        )

        return { uncertain: true, waitUntil: null }
      }

      const token = randomUUID()
      const expiresAt = new Date(now.getTime() + this.options.deliveryClaimLeaseMs)

      await this.store.updateDelivery(
        {
          id,
          patch: {
            status: DELIVERY_STATUSES.PROCESSING,
            attemptCount: 'increment',
            claimToken: token,
            claimedAt: now,
            claimExpiresAt: expiresAt,
            lastError: null,
            updatedAt: now,
          },
        },
        tx,
      )

      return {
        id,
        token,
        expiresAt,
        signal: input.signal,
        inTurn: false,
        lost: false,
        ...(await this.claimRecipients(tx, id)),
      }
    })
  }

  private async claimRecipients(tx: TTx, deliveryId: string) {
    if (!this.store.hasRecipients) {
      return { recipientIds: [], uncertain: 0 }
    }

    await this.fileUncertain(tx, deliveryId)

    const unsettled = await this.store.findRecipients(tx, {
      deliveryId,
      statuses: [DELIVERY_RECIPIENT_STATUSES.PENDING, DELIVERY_RECIPIENT_STATUSES.FAILED],
    })

    const recipientIds = unsettled
      .filter((recipient) => recipient.lastError !== DELIVERY_UNCERTAIN)
      .map((recipient) => recipient.id)

    return { recipientIds, uncertain: unsettled.length - recipientIds.length }
  }

  private async deliverAll(claim: DeliveryClaim, messages: DeliveryMessage<TTx, TReceipt>[]) {
    // Without a row for each person, the messages share one mark: two at once would mix it up.
    const size = this.store.hasRecipients ? this.options.deliveryConcurrency : 1
    const outcomes: MessageOutcome[] = []

    for (let index = 0; index < messages.length; index += size) {
      outcomes.push(
        ...(await Promise.all(
          messages.slice(index, index + size).map((message) => this.deliver(claim, message)),
        )),
      )
    }

    return outcomes
  }

  private async deliver(
    claim: DeliveryClaim,
    message: DeliveryMessage<TTx, TReceipt>,
  ): Promise<MessageOutcome> {
    if (isOver(claim)) {
      return 'remaining'
    }

    let inFlight = false

    try {
      const prepared = await message.prepare()

      if (!prepared) {
        await this.mark(claim, { message, outcome: 'skipped' })

        return 'skipped'
      }

      // Preparing may have outlasted the claim, and another run may then send this message.
      if (isOver(claim)) {
        return 'remaining'
      }

      if (!(await this.markInFlight(claim, message))) {
        return claim.lost ? 'remaining' : 'failed'
      }

      inFlight = true

      let receipt: TReceipt | null

      try {
        receipt = await prepared.send()
      } catch (error) {
        if (!this.mayHaveLeft(error)) {
          await prepared.refused?.()
          inFlight = false
        }

        throw error
      }

      if (receipt !== null && receipt !== undefined) {
        await this.onMessageSent?.({
          name: this.name,
          deliveryId: claim.id,
          recipientId: message.recipientId ?? null,
          recipient: message.recipient,
          receipt,
        })
      }

      await this.store.transaction(async (tx) => {
        await prepared.sent?.(tx)

        if (!(await this.markSent(claim, { message, tx }))) {
          throw new OutboxError(`Another run took this delivery of ${this.name} over.`, {
            code: 'E_DELIVERY_CLAIM_LOST',
          })
        }
      })

      return 'sent'
    } catch (error) {
      this.telemetry.log({
        level: 'error',
        message: `A message of ${this.name} could not be delivered.`,
        error: this.telemetry.sanitizeError(error),
        fields: { delivery: { kind: this.name, id: claim.id, uncertain: inFlight } },
      })

      if (inFlight) {
        claim.uncertain += 1

        return 'uncertain'
      }

      await this.mark(claim, { message, outcome: 'failed' })

      return 'failed'
    }
  }

  /** False when this run no longer holds the message: another one took it over. */
  private async markInFlight(claim: DeliveryClaim, message: DeliveryMessage<TTx, TReceipt>) {
    if (this.store.hasRecipients && message.recipientId) {
      return await this.store.updateRecipient({
        id: message.recipientId,
        deliveryId: claim.id,
        claimToken: claim.token,
        statuses: [DELIVERY_RECIPIENT_STATUSES.PENDING, DELIVERY_RECIPIENT_STATUSES.FAILED],
        excludeUncertain: true,
        patch: {
          status: DELIVERY_RECIPIENT_STATUSES.PROCESSING,
          attemptCount: 'increment',
          lastError: DELIVERY_UNCERTAIN,
          updatedAt: new Date(),
        },
      })
    }

    return await this.markDelivery(claim, { lastError: DELIVERY_UNCERTAIN })
  }

  /** Writes the mark on the delivery itself. False when another run took it over. */
  private async markDelivery(
    claim: DeliveryClaim,
    input: { lastError: string | null; tx?: TTx },
  ): Promise<boolean> {
    const held = await this.store.updateDelivery(
      {
        id: claim.id,
        claimToken: claim.token,
        patch: { lastError: input.lastError, updatedAt: new Date() },
      },
      input.tx,
    )

    if (!held && claim.inTurn) {
      claim.lost = true
    }

    return held
  }

  /** Takes back the mark of a message whose fate is known, unless an earlier one still needs it. */
  private async unmarkDelivery(claim: DeliveryClaim, tx?: TTx) {
    return await this.markDelivery(claim, {
      lastError: claim.uncertain > 0 ? DELIVERY_UNCERTAIN : null,
      tx,
    })
  }

  /**
   * Marks a message sent in the transaction of its own writes. A delivery that is this one message
   * is over with it: closed any later, a crash in between would send it again. One of several sent
   * in turn leaves the delivery open for the next. False when another run took the delivery over.
   */
  private async markSent(
    claim: DeliveryClaim,
    { message, tx }: { message: DeliveryMessage<TTx, TReceipt>; tx: TTx },
  ) {
    if (claim.inTurn) {
      return await this.unmarkDelivery(claim, tx)
    }

    if (!this.store.hasRecipients || !message.recipientId) {
      return await this.close(claim, { tx, status: DELIVERY_STATUSES.SENT, lastError: null })
    }

    const now = new Date()

    return await this.store.updateRecipient(
      {
        id: message.recipientId,
        deliveryId: claim.id,
        claimToken: claim.token,
        patch: {
          status: DELIVERY_RECIPIENT_STATUSES.SENT,
          lastError: null,
          sentAt: now,
          updatedAt: now,
        },
      },
      tx,
    )
  }

  /** Marks a message that did not leave, unless another run took the delivery over. */
  private async mark(
    claim: DeliveryClaim,
    input: { message: DeliveryMessage<TTx, TReceipt>; outcome: 'failed' | 'skipped' },
  ) {
    if (!this.store.hasRecipients || !input.message.recipientId) {
      await this.unmarkDelivery(claim)

      return
    }

    const patch = {
      failed: {
        status: DELIVERY_RECIPIENT_STATUSES.FAILED,
        lastError: 'Preparing or sending the message failed.',
      },
      skipped: {
        status: DELIVERY_RECIPIENT_STATUSES.SKIPPED,
        lastError: 'The recipient no longer qualifies.',
      },
    }[input.outcome]

    await this.store.updateRecipient({
      id: input.message.recipientId,
      deliveryId: claim.id,
      claimToken: claim.token,
      patch: { ...patch, updatedAt: new Date() },
    })
  }

  /** A message still marked in flight once nobody is sending it: its answer was lost. */
  private async fileUncertain(tx: TTx, deliveryId: string) {
    await this.store.updateRecipients(tx, {
      deliveryId,
      statuses: [DELIVERY_RECIPIENT_STATUSES.PROCESSING],
      patch: {
        status: DELIVERY_RECIPIENT_STATUSES.FAILED,
        lastError: DELIVERY_UNCERTAIN,
        updatedAt: new Date(),
      },
    })
  }

  private async settle(
    claim: DeliveryClaim,
    result: Pick<DeliveryCounts, 'failed' | 'uncertain'> & { remaining: number },
  ) {
    await this.whileHeld(claim, async (tx) => {
      if (this.store.hasRecipients) {
        await this.fileUncertain(tx, claim.id)
      }

      if (result.failed > 0 || result.uncertain > 0) {
        await this.close(claim, {
          tx,
          status: DELIVERY_STATUSES.FAILED,
          lastError:
            result.uncertain > 0
              ? DELIVERY_UNCERTAIN
              : `${result.failed} recipient delivery failure(s).`,
        })

        return
      }

      if (result.remaining > 0) {
        // Nothing went wrong: the next run carries on.
        await this.close(claim, { tx, status: DELIVERY_STATUSES.PLANNED, lastError: null })

        return
      }

      const reached = !this.store.hasRecipients || (await this.hasReached(tx, claim.id))

      await this.close(claim, {
        tx,
        status: reached || !this.store.canSkip ? DELIVERY_STATUSES.SENT : DELIVERY_STATUSES.SKIPPED,
        lastError: null,
      })
    })
  }

  /** Whether at least one person received the delivery. */
  private async hasReached(tx: TTx, deliveryId: string) {
    const reached = await this.store.findRecipients(tx, {
      deliveryId,
      statuses: [DELIVERY_RECIPIENT_STATUSES.SENT],
    })

    return reached.length > 0
  }

  private async skip(claim: DeliveryClaim, reason: string | undefined) {
    await this.whileHeld(claim, async (tx) => {
      if (this.store.hasRecipients) {
        await this.store.updateRecipients(tx, {
          deliveryId: claim.id,
          statuses: [
            DELIVERY_RECIPIENT_STATUSES.PENDING,
            DELIVERY_RECIPIENT_STATUSES.PROCESSING,
            DELIVERY_RECIPIENT_STATUSES.FAILED,
          ],
          // Whoever may have been reached stays that way, for an operator to check.
          excludeUncertain: true,
          patch: { status: DELIVERY_RECIPIENT_STATUSES.SKIPPED, updatedAt: new Date() },
        })
      }

      if (claim.uncertain > 0) {
        await this.close(claim, {
          tx,
          status: DELIVERY_STATUSES.FAILED,
          lastError: DELIVERY_UNCERTAIN,
        })

        return
      }

      await this.close(claim, {
        tx,
        status: this.store.canSkip ? DELIVERY_STATUSES.SKIPPED : DELIVERY_STATUSES.FAILED,
        lastError: reason ?? null,
      })
    })
  }

  /** A run that outlived its claim leaves the delivery to the one that took it over. */
  private async whileHeld(claim: DeliveryClaim, change: (tx: TTx) => Promise<void>) {
    await this.store.transaction(async (tx) => {
      if (await this.store.lockDelivery(tx, { id: claim.id, claimToken: claim.token })) {
        await change(tx)
      }
    })
  }

  /** Gives the claim up. False when another run already holds the delivery. */
  private async close(
    claim: DeliveryClaim,
    input: { tx: TTx; status: DeliveryStatus; lastError: string | null },
  ) {
    const now = new Date()

    return await this.store.updateDelivery(
      {
        id: claim.id,
        claimToken: claim.token,
        patch: {
          status: input.status,
          claimToken: null,
          claimedAt: null,
          claimExpiresAt: null,
          lastError: input.lastError,
          sentAt: input.status === DELIVERY_STATUSES.SENT ? now : null,
          skippedAt: input.status === DELIVERY_STATUSES.SKIPPED ? now : null,
          updatedAt: now,
        },
      },
      input.tx,
    )
  }
}

/**
 * The task outcome of a delivery run: what a delivery handler returns.
 *
 * A run that ended before its last message spends no retry, as long as it got through some of them.
 * One that reached nobody would start over for ever, so it goes down the ladder.
 */
export const deliveryTaskOutcome = (
  run: DeliveryRun,
): TaskOutcome<{ sent: number; skipped: number }> => {
  if (!run.claimed && run.waitUntil) {
    return taskWait({ reason: 'DELIVERY_HELD', until: run.waitUntil })
  }

  if (run.claimed && run.remaining > 0 && run.failed === 0 && run.sent + run.skipped > 0) {
    return taskAgain({ at: new Date() })
  }

  if (run.claimed && run.failed + run.remaining > 0) {
    return taskRetry({ code: 'DELIVERY_FAILED' })
  }

  if (run.uncertain) {
    return taskFail({
      code: DELIVERY_UNCERTAIN,
      error: 'The message may have been accepted. Check it before requeueing this delivery.',
    })
  }

  return run.claimed ? taskDone({ sent: run.sent, skipped: run.skipped }) : taskSkip('NOT_PENDING')
}

/** The fields a delivery run adds to a wide event. */
export const deliveryEvent = (run: DeliveryRun) => {
  if (!run.claimed) {
    return {
      delivery: { claimed: false, uncertain: run.uncertain },
      outcome: run.uncertain ? 'failed' : 'not-claimed',
    }
  }

  const { failed, remaining, sent, skipped, uncertain } = run

  return {
    delivery: { sent, failed, skipped, uncertain, remaining },
    outcome: failed > 0 || uncertain > 0 ? 'failed' : 'succeeded',
  }
}
