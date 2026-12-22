/** The switches that are on, as a feature-flag service would answer. */
export const features = {
  enabledKeys: async (): Promise<Set<string>> => new Set(['mailer']),
}
