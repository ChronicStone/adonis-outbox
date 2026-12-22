/** Renders an invoice and e-mails it. */
export default class InvoiceMailer {
  /** Renders the invoice as a PDF. */
  declare render: (invoiceId: string, options?: { signal?: AbortSignal }) => Promise<Uint8Array>
  /** Sends it, and returns the id the provider gave the message. */
  declare send: (invoiceId: string, pdf: Uint8Array) => Promise<string>
}
