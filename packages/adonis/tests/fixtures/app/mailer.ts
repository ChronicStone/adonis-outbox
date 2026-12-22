/** What a handler gets injected. */
export default class Mailer {
  readonly sent: string[] = []

  async send(to: string): Promise<string> {
    this.sent.push(to)

    return `message-${this.sent.length}`
  }
}
