import type { AnyTaskKindDefinition, AnyTaskRegistry } from './types.js'

/** The switch that can hold a kind, or null when none does. */
export const switchKeyOf = (definition: AnyTaskKindDefinition | undefined): string | null => {
  const key = definition?.switch

  return key === undefined || key === false ? null : key
}

/** The kinds each switch can hold, by switch. */
export const kindsBySwitch = (registry: AnyTaskRegistry): Map<string, string[]> => {
  const kinds = new Map<string, string[]>()

  for (const [kind, definition] of Object.entries(registry)) {
    const key = switchKeyOf(definition)

    if (key !== null) {
      kinds.set(key, [...(kinds.get(key) ?? []), kind])
    }
  }

  return kinds
}
