/** A hosted feature-flag service. */
export declare const flagClient: {
  isOn: (key: string, options: { signal: AbortSignal }) => Promise<boolean>
}
