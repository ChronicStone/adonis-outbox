/** The provider answered that it will not send the message. */
export class MailRefusedError extends Error {
  override name = 'MailRefusedError'
}

export declare const sendMail: (message: { to: string; subject: string }) => Promise<void>
