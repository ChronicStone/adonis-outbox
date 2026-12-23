export type SwitchDefault = 'enabled' | 'disabled'

export interface SwitchDefinition {
  /** What the switch says until an operator says otherwise. Left out, it is `enabled`. */
  default?: SwitchDefault
  /** What it holds, for whoever operates it. */
  description?: string
}

export type SwitchDefinitions = Record<string, SwitchDefinition>

/** The switches an application has. */
export interface SwitchCatalog<TDefs extends SwitchDefinitions = SwitchDefinitions> {
  readonly definitions: TDefs
}

/** The keys of a catalog, or of an `OutboxSwitches`. */
export type SwitchKey<TCatalog extends { readonly definitions: object }> =
  keyof TCatalog['definitions'] & string

/**
 * Declares the switches that can hold task kinds:
 *
 * ```ts
 * const switches = defineSwitches({
 *   mailer: { description: 'Every e-mail' },
 *   crm: { default: 'disabled' },
 * })
 * ```
 */
export const defineSwitches = <const TDefs extends SwitchDefinitions>(
  definitions: TDefs,
): SwitchCatalog<TDefs> => ({ definitions })
