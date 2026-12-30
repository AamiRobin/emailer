import { decryptCredentials } from "../crypto/credentials"
import {
  getAccount,
  toEmailAccount,
  type AccountRow,
} from "../db/accounts"
import type { SqlExecutor } from "../db/executor"
import { getMessage } from "../db/messages"
import type { EmailProvider, ProviderCredentials } from "../email/types"
import { ProviderAuthError } from "../email/types"
import {
  encodeHeaderValue,
  formatAddress,
  formatDate,
  generateMessageId,
} from "../email/mime-builder"
import { getProvider } from "../email/provider-factory"

/**
 * RFC 8098 Message Disposition Notifications (read receipts): reading the
 * sender's `Disposition-Notification-To` request, recording the user's
 * decision locally, and transmitting an MDN (multipart/report with a
 * message/disposition-notification part) through the account's provider.
 *
 * Mail clients ask; the user decides. Nothing is sent automatically when
 * a message is opened — the reading UI shows a banner with explicit
 * Send/Don't send actions, and the decision is stored per message so the
 * prompt never repeats.
 */

export type ReadReceiptDecision = "sent" | "declined"

const EMAIL_ADDRESS =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/

/** Pull the first usable mailbox address from a Disposition-Notification-To
 * header value: `Name <addr>`, `<addr>`, or a bare `addr`. Returns null for
 * missing, malformed, or multi-line values. */
export function extractMailboxAddress(value: string | null | undefined): string | null {
  if (!value) return null
  const cleaned = value.replace(/[\r\n]+/g, " ").trim()
  if (!cleaned) return null
  const angle = /<\s*([^<>\s,;]+)\s*>/.exec(cleaned)
  const candidate =
    angle?.[1] ?? /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+/.exec(cleaned)?.[0]
  if (!candidate) return null
  const trimmed = candidate.trim()
  return EMAIL_ADDRESS.test(trimmed) ? trimmed : null
}

/**
 * Parse the stored `messages.headers` JSON and return the requested
 * receipt address, or null when the message did not request one. The
 * header map is written by the sync engines (keyed lowercase).
 */
export function dispositionNotificationTarget(
  headers: string | null
): string | null {
  if (!headers) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(headers)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null
  }
  const record = parsed as Record<string, unknown>
  const value =
    record["disposition-notification-to"] ??
    Object.entries(record).find(
      ([key]) => key.toLowerCase() === "disposition-notification-to"
    )?.[1]
  return typeof value === "string" ? extractMailboxAddress(value) : null
}

export async function getReadReceiptDecision(
  executor: SqlExecutor,
  messageId: string
): Promise<ReadReceiptDecision | null> {
  const rows = await executor.select<{ decision: string }>(
    "SELECT decision FROM read_receipt_decisions WHERE message_id = $1",
    [messageId]
  )
  const decision = rows[0]?.decision
  return decision === "sent" || decision === "declined" ? decision : null
}

export async function recordReadReceiptDecision(
  executor: SqlExecutor,
  messageId: string,
  decision: ReadReceiptDecision
): Promise<void> {
  await executor.execute(
    `INSERT INTO read_receipt_decisions (message_id, decision, decided_at)
     VALUES ($1, $2, $3)
     ON CONFLICT(message_id) DO UPDATE SET
       decision = excluded.decision,
       decided_at = excluded.decided_at`,
    [messageId, decision, Math.floor(Date.now() / 1000)]
  )
}

export interface BuildMdnInput {
  account: { email: string; displayName?: string | null }
  /** The Disposition-Notification-To address the receipt goes to. */
  target: string
  originalSubject: string | null
  originalMessageId: string | null
  now?: Date
  /** Test seam for deterministic output. */
  boundary?: string
  messageId?: string
}

export interface BuiltMdn {
  mime: string
  messageId: string
}

function randomBoundary(): string {
  const bytes = new Uint8Array(12)
  globalThis.crypto.getRandomValues(bytes)
  return `emailer_mdn_${Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("")}`
}

/**
 * Build the RFC 8098 MDN as a complete RFC 822 message:
 * multipart/report (report-type=disposition-notification) with a
 * human-readable explanation and a machine-readable
 * message/disposition-notification part. The target and Message-ID are
 * sanitized so no header can inject a new line.
 */
export function buildMdnMime(input: BuildMdnInput): BuiltMdn {
  const now = input.now ?? new Date()
  const accountEmail = input.account.email.replace(/[\r\n]+/g, "").trim()
  const target = extractMailboxAddress(input.target)
  if (!target) {
    throw new Error("The read-receipt address is not a valid email address.")
  }
  if (!accountEmail) {
    throw new Error("The account has no email address to send a receipt from.")
  }
  const messageId =
    input.messageId ?? generateMessageId(accountEmail)
  const boundary = input.boundary ?? randomBoundary()
  const subjectText = (input.originalSubject ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim()
  const subject = encodeHeaderValue(
    subjectText ? `Read: ${subjectText}` : "Read receipt"
  )
  const from = formatAddress({
    ...(input.account.displayName
      ? { name: input.account.displayName }
      : {}),
    email: accountEmail,
  })
  const originalId =
    input.originalMessageId?.replace(/[\r\n]+/g, "").trim() || null
  const lines = [
    `From: ${from}`,
    `To: ${formatAddress({ email: target })}`,
    `Subject: ${subject}`,
    `Date: ${formatDate(now)}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/report; report-type=disposition-notification; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    `Your message was displayed on ${now.toUTCString()}.`,
    "",
    `--${boundary}`,
    "Content-Type: message/disposition-notification",
    "",
    "Reporting-UA: Emailer",
    `Final-Recipient: rfc822; ${accountEmail}`,
    ...(originalId ? [`Original-Message-ID: ${originalId}`] : []),
    "Disposition: manual-action/MDN-sent-manually; displayed",
    "",
    `--${boundary}--`,
    "",
  ]
  return {
    mime: lines.join("\r\n"),
    messageId,
  }
}

export interface ReadReceiptDeps {
  /** Test seam: replace provider construction. */
  provider?: EmailProvider
  /** Test seam: freeze the MDN date. */
  now?: Date
}

async function credentialsFor(account: ReturnType<typeof toEmailAccount>): Promise<ProviderCredentials> {
  if (account.type !== "imap") return { password: "" }
  const envelope = await decryptCredentials<ProviderCredentials>(
    account.credentialsJson ?? null
  )
  if (!envelope?.password) {
    throw new ProviderAuthError(
      account.id,
      "imap",
      "no stored password for imap account; re-authentication required"
    )
  }
  return envelope
}

/**
 * Send the read receipt for a message that requested one and record the
 * decision. Throws when the message no longer exists, did not request a
 * receipt, or the provider rejects the transmission — in which case no
 * decision is recorded and the banner's Send button stays available.
 */
export async function sendReadReceipt(
  executor: SqlExecutor,
  accountId: string,
  messageId: string,
  deps: ReadReceiptDeps = {}
): Promise<void> {
  const row: AccountRow | null = await getAccount(executor, accountId)
  if (!row) {
    throw new Error("The account for this message no longer exists.")
  }
  const message = await getMessage(executor, messageId)
  if (!message) {
    throw new Error("This message no longer exists.")
  }
  if (message.account_id !== accountId) {
    throw new Error("This message does not belong to the active account.")
  }
  const target = dispositionNotificationTarget(message.headers)
  if (!target) {
    throw new Error("This message did not request a read receipt.")
  }
  const account = toEmailAccount(row)
  const provider =
    deps.provider ?? getProvider(account, await credentialsFor(account))

  const built = buildMdnMime({
    account: { email: row.email, displayName: row.display_name },
    target,
    originalSubject: message.subject,
    originalMessageId: message.message_id_header,
    ...(deps.now ? { now: deps.now } : {}),
  })
  await provider.sendMessage({
    from: {
      email: row.email,
      ...(row.display_name ? { name: row.display_name } : {}),
    },
    to: [{ email: target }],
    subject: message.subject
      ? `Read: ${message.subject}`
      : "Read receipt",
    messageId: built.messageId,
    rawMime: built.mime,
  })
  await recordReadReceiptDecision(executor, messageId, "sent")
}
