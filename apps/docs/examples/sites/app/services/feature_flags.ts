/** The switches that are on, kept by the app. */
export default class FeatureFlags {
  async enabledKeys(): Promise<Set<string>> {
    return new Set(['mailer', 'builds'])
  }
}
