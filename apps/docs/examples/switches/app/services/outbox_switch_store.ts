import type { SwitchKey, SwitchStore } from 'adonis-outbox'
import { inArray } from 'drizzle-orm'
import { featureFlags } from '#database/feature_flags'
import { db } from '#services/db'
import type { switches } from '#start/switches'

type Key = SwitchKey<typeof switches>

export default class OutboxSwitchStore implements SwitchStore<Key> {
  readonly source = 'feature_flag'

  async read(keys: readonly Key[]) {
    const rows = await db
      .select()
      .from(featureFlags)
      .where(inArray(featureFlags.key, [...keys]))

    const flags = new Map(rows.map((flag) => [flag.key, flag.enabled]))

    return new Map(keys.map((key) => [key, flags.get(key) ?? 'default'] as const))
  }
}
