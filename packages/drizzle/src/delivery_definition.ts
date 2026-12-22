import type { DELIVERY_RECIPIENT_STATUSES, DELIVERY_STATUSES } from '@adonis-outbox/core'
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core'

type Columns<TName extends string> = Record<TName, AnyPgColumn>

/** A table of the application that holds deliveries, whatever other columns it has. */
export type DrizzleDeliveryTable = PgTable &
  Columns<
    | 'attemptCount'
    | 'claimExpiresAt'
    | 'claimToken'
    | 'claimedAt'
    | 'id'
    | 'lastError'
    | 'sentAt'
    | 'status'
    | 'updatedAt'
  > &
  /** A table whose own `status` means something else keeps the delivery's in `deliveryStatus`. */
  Partial<Columns<'deliveryStatus' | 'plannedAt' | 'skippedAt'>>

/** The people one delivery reaches, a row for each. */
export type DrizzleDeliveryRecipientTable = PgTable &
  Columns<'attemptCount' | 'deliveryId' | 'id' | 'lastError' | 'sentAt' | 'status' | 'updatedAt'>

type ValueOf<TColumn extends AnyPgColumn> = TColumn['_']['data']

/** What the delivery's status column accepts. */
type DeliveryStatusOf<TTable extends DrizzleDeliveryTable> = TTable extends {
  deliveryStatus: infer TColumn extends AnyPgColumn
}
  ? ValueOf<TColumn>
  : ValueOf<TTable['status']>

/** Where one kind of delivery keeps its state, and the names its table gives to each status. */
export interface DrizzleDeliveryDefinition<
  TTable extends DrizzleDeliveryTable = DrizzleDeliveryTable,
  TRecipients extends DrizzleDeliveryRecipientTable = DrizzleDeliveryRecipientTable,
> {
  /** The task kind that sends these deliveries. */
  taskKind: string
  table: TTable
  /** Without `SKIPPED`, a delivery that reaches nobody ends as sent, or failed when it is refused. */
  statuses: Record<
    Exclude<keyof typeof DELIVERY_STATUSES, 'SKIPPED'>,
    DeliveryStatusOf<NoInfer<TTable>>
  > & { SKIPPED?: DeliveryStatusOf<NoInfer<TTable>> }
  recipients?: {
    table: TRecipients
    statuses: Record<
      keyof typeof DELIVERY_RECIPIENT_STATUSES,
      ValueOf<NoInfer<TRecipients>['status']>
    >
  }
  /** For the application: what its messages are filed under. The store does not read it. */
  subjectType?: string
}

export const statusColumn = (table: DrizzleDeliveryTable): AnyPgColumn =>
  table.deliveryStatus ?? table.status
