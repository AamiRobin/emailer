import type { LabelType, SpecialUse } from "../db/labels"

/**
 * Provider-agnostic mail surface (design D2). Sync, composer and
 * organization features consume these types only — never Tauri commands —
 * so Gmail (task 4.2) and IMAP/SMTP stay interchangeable behind one
 * interface. The IMAP wire contract (Tauri command shapes) lives in
 * invoke.ts; this file stays transport-free.
 */

export type AccountType = "gmail" | "imap" | "microsoft"

export type AccountStatus = "active" | "auth-error"

/** Transport security, mirroring the Rust `Security` enum. */
export type SecurityKind = "tls" | "starttls" | "none"

/** Message importance carried by the Importance / X-Priority headers. */
export type EmailImportance = "high" | "low"

/**
 * Mirrors the `accounts` table (see migrations.ts v1). `credentialsJson`
 * is the AES-GCM envelope placeholder — decryption lands in task 5.1 and
 * stays opaque here; live credentials are passed separately (see
 * ProviderCredentials) and never round-trip through this DTO.
 */
export interface EmailAccount {
  id: string
  type: AccountType
  email: string
  displayName?: string
  /** IMAP/SMTP connection config; unused for gmail accounts. */
  imapHost?: string
  imapPort?: number
  imapSecurity?: SecurityKind
  smtpHost?: string
  smtpPort?: number
  smtpSecurity?: SecurityKind
  /** Encrypted credentials envelope as persisted; opaque until task 5.1. */
  credentialsJson?: string
  oauthScope?: string
  oauthClientId?: string
  /** Delta-sync cursors: gmail history id plus a labels-sync marker. */
  gmailHistoryId?: string
  labelsSyncedAt?: number
  status: AccountStatus
  /** Per-account background sync cadence in minutes; 0 = manual only. */
  syncIntervalMinutes?: number
  /** IMAP IDLE watcher opt-in (IMAP accounts; default true). */
  instantUpdates?: boolean
  /** Per-account automatic Cc/Bcc recipients (Settings → Accounts). */
  autoCc?: EmailAddress[]
  autoBcc?: EmailAddress[]
  /** unix epoch seconds */
  lastSyncAt?: number
  lastFullSyncAt?: number
  isActive: boolean
  isPinned: boolean
  /** unix epoch seconds */
  createdAt?: number
}

/**
 * Plaintext credentials for one provider call. The caller decrypts
 * (task 5.1); providers receive them per getProvider/create* call and
 * must never persist them.
 */
export interface ProviderCredentials {
  /** imap: the account password. gmail: unused (OAuth token manager, 4.2). */
  password: string
  /** Accept invalid/self-signed certificates (local mail bridges). Dev only. */
  acceptInvalidCerts?: boolean
}

/**
 * A synced folder in the label model. `specialUse` is normalized to the
 * labels-table vocabulary (RFC 6154 role "junk" → "spam"); system label
 * ids are deterministic so folder→label sync stays idempotent.
 */
export interface EmailFolder {
  /** Deterministic label id: "INBOX"/"SENT"/… for system, "folder-<path>" for user. */
  id: string
  /** Display name: canonical ("Inbox") for system folders, leaf name for user folders. */
  name: string
  /** Full folder path exactly as the server reports it. */
  path: string
  type: LabelType
  specialUse: SpecialUse | null
  /** Hierarchy delimiter ("/", "." or "" when flat). */
  delimiter: string
}

/**
 * Provider-agnostic label descriptor mirroring the labels table
 * (db/labels.ts LabelInput). Folders already carry the IMAP side; gmail
 * label sync (4.2) produces these directly.
 */
export interface EmailLabel {
  id: string
  accountId: string
  /** Full name, including "/" hierarchy segments. */
  name: string
  gmailLabelId?: string
  imapFolderName?: string
  specialUse?: SpecialUse
  color?: string
  type: LabelType
}

/** `{ name?, email }` participant, same shape as db ContactRef. */
export interface EmailAddress {
  name?: string
  email?: string
}

/** Attachment part metadata (content bytes are fetched on demand, D15). */
export interface NormalizedAttachment {
  /** imap MIME section path ("1.2") / gmail attachment id. */
  partId: string
  filename: string
  mimeType: string
  size: number
  /** cid: for inline references from the HTML body. */
  contentId?: string
  isInline: boolean
}

/**
 * Mirrors the IMAP wire message but provider-agnostic. The IMAP provider
 * fills the base fields; gmail-shaped slots are optional and documented
 * for 4.2 so it can share this DTO without breaking the shape.
 */
export interface NormalizedMessage {
  /** imap: folder-local UID. */
  uid: number
  /** imap system flags/keywords ("\Seen", "\Flagged", …). */
  flags: string[]
  /** RFC 5322 Message-ID header. */
  messageId?: string
  inReplyTo?: string
  /** Space-separated References chain, newest last. */
  references?: string
  subject?: string
  from: EmailAddress[]
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc: EmailAddress[]
  /** Date header as unix seconds (fallback INTERNALDATE, else 0). */
  date: number
  textBody?: string
  htmlBody?: string
  /** Raw RFC 822 size in octets. */
  size: number
  attachments: NormalizedAttachment[]
  /** imap: full folder path the message was fetched from. */
  folder?: string
  // List-unsubscribe headers (task 18.3, design D13): the RFC 2369 /
  // 8058 pair, captured verbatim from the provider surface (gmail
  // payload.headers; imap via the Rust ImapMessage raw header fields).
  /** `List-Unsubscribe` value (comma-separated angle-bracket targets). */
  listUnsubscribe?: string
  /** `List-Unsubscribe-Post` value (one-click = "List-Unsubscribe=One-Click"). */
  listUnsubscribePost?: string
  /** `Disposition-Notification-To` value, verbatim (RFC 8098 read receipt
   * request). Undefined when the message did not request a receipt. */
  readReceiptTo?: string
  /** High/low importance parsed from Importance / X-Priority; undefined = normal. */
  importance?: EmailImportance
  /**
   * Consolidated SPF/DKIM/DMARC verdicts from the message's
   * Authentication-Results headers (task 2.1, design D10) — compact
   * "spf=pass;dkim=fail;dmarc=none", worst value wins per mechanism
   * across multiple headers (see email/auth-results.ts for the grammar,
   * shared with the Rust parser). Undefined when no header evaluated any
   * mechanism (spec: no headers → no badge).
   */
  authResults?: string
  // Gmail-shaped slots (4.2): the imap provider leaves these unset.
  /** Gmail unique message id. */
  gmailId?: string
  /** Gmail thread id. */
  gmailThreadId?: string
  /** Gmail label ids applied server-side. */
  labelIds?: string[]
  /** Gmail history id at fetch time. */
  historyId?: string
  // Microsoft-Graph-shaped slots (parity-round-2, task 3.2): gmail/imap
  // providers leave these unset. Graph has no labels — label operations
  // are local-only for these accounts.
  /** Graph message id (opaque, URL-safe base64-ish string). */
  graphId?: string
  /** Graph conversationId — the server-side thread grouping. */
  graphThreadId?: string
  /** Graph folder id the message was fetched from. */
  graphFolderId?: string
}

/**
 * One outgoing attachment (task 8.5): raw file bytes, base64-encoded so
 * the field survives every JSON hop unchanged (the queue's
 * payload_json, the Tauri invoke bridge, Gmail's REST payload). Standard
 * padded base64 — the Rust side decodes with base64::STANDARD.
 */
export interface OutgoingAttachment {
  filename: string
  /** Unknown/absent falls back to application/octet-stream. */
  mimeType?: string
  contentBase64: string
}

export interface SendEmailInput {
  /**
   * The ENVELOPE sender: the authenticated account's primary address.
   * Stays the account identity even when an alias sends (design D10) —
   * SMTP MAIL FROM / the Gmail API user are always the account itself.
   */
  from: { name?: string; email: string }
  /**
   * Header-only sender override (design D10, task 16.2): when set, the
   * MIME From header carries this alias while `from` keeps the envelope.
   * The Gmail raw message shows the alias (send-as); providers that
   * derive the wire envelope from this DTO (SMTP) ignore the alias and
   * use `from`, so the envelope can never diverge from the credentials.
   */
  fromAlias?: { name?: string; email: string }
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject: string
  htmlBody?: string
  textBody?: string
  /** Message-ID being replied to, e.g. "<msg-0@example.com>". */
  inReplyTo?: string
  /** Space-separated References chain, oldest first. */
  references?: string
  /** Send with a specific Message-ID; when absent the server generates one. */
  messageId?: string
  /**
   * Ask the recipient's mail client for a read receipt (RFC 8098): adds a
   * `Disposition-Notification-To` header naming the sender. IMAP accounts
   * route through the TS MIME builder (raw SMTP) when set so the header is
   * never lost.
   */
  requestReadReceipt?: boolean
  /** High/low importance (Importance + X-Priority headers); omit for normal. */
  importance?: EmailImportance
  /**
   * Complete prebuilt RFC 822 message (read receipts / MDN reports). When
   * present every provider transmits these bytes verbatim — same contract
   * as pgpMime, but not PGP-specific.
   */
  rawMime?: string
  /** Files to attach; both providers transmit them as multipart/mixed
   * parts around the alternative body. */
  attachments?: OutgoingAttachment[]
  /**
   * PGP/MIME prebuilt message (task 18.5, design D11): the COMPLETE RFC
   * 822 message sendComposerDraft built and signed/encrypted at enqueue
   * time — the passphrase exists only there, so the queue must carry the
   * FINISHED PGP/MIME for verbatim replay. When present, providers
   * transmit exactly this instead of building from the fields above;
   * those fields stay populated for the local bookkeeping surfaces
   * (failed-send subject/recipient counts, provisional Sent filing).
   * Every shipped provider carries it: gmail via messages.send raw,
   * imap via the raw SMTP command (smtp_send_raw_email).
   */
  pgpMime?: string
}

export interface SendEmailResult {
  /** The Message-ID that was transmitted. */
  messageId: string
}

/**
 * Where a local draft's SERVER mirror lives (design D9, task 17.x).
 * Stored JSON-encoded in `local_drafts.server_draft_ref` (migration v5);
 * the queue's draft ops address the mirror through it.
 *
 * - gmail: the Drafts API draft id (drafts.update/delete address it).
 * - imap: the folder path plus the appended copy's UID (found by the
 *   draft's stable Message-ID after imap_append, which returns nothing).
 */
export type ServerDraftRef =
  | { provider: "gmail"; draftId: string }
  | { provider: "imap"; folder: string; uid: number }

/** Message selector: either an explicit uid set or "n most recent". */
export interface FetchQuery {
  /** imap UID set, e.g. "104:*", "1:100", "1,5,9". */
  uidSet?: string
  /** Fetch the n most recent messages instead of an explicit set. */
  last?: number
  /**
   * Download-boundary hint (unix epoch seconds) for the history window
   * (parity-round-3 task 3.2, design D6): messages OLDER than `since` are
   * out of the requested set. Providers that can push the boundary
   * server-side honor it there (gmail: an `after:` search term; microsoft:
   * a `receivedDateTime ge` $filter on the folder list); providers without
   * a server-side seam ignore it and the caller filters client-side. Only
   * ever sent on initial-download passes — never on delta sync.
   */
  since?: number
  /**
   * Exclusive upper edge (unix epoch seconds) for a bounded RANGE fetch —
   * the widening backfill's "newly covered range" upper bound. Absent on
   * plain initial passes (open-ended downward). Same provider support
   * matrix as `since` (gmail: a `before:` search term; elsewhere the
   * caller filters client-side).
   */
  until?: number
}

/** Snapshot of a folder's state (from SELECT), used as sync cursor input. */
export interface FolderStatus {
  uidValidity: number
  uidNext: number
  exists: number
  unseen: number
}

export interface FetchMessagesResult {
  messages: NormalizedMessage[]
  folderStatus: FolderStatus
}

export interface MessageFlags {
  uid: number
  flags: string[]
  /** Exact provider message id when the provider has no numeric uids
   * (microsoft: the Graph message id; gmail/imap leave it unset). */
  providerMessageId?: string
}

/** Provider-agnostic message handle: imap addresses by (folder, uid); the
 * gmail provider prefers providerMessageId (the exact opaque string id)
 * and falls back to uid when only a numeric id is available. */
export interface MessageRef {
  /** Full folder path (imap). */
  folder: string
  /** imap UID / gmail numeric message id (0 when the id is non-numeric
   * and providerMessageId carries the identity instead). */
  uid: number
  /** Exact provider message id (gmail). Real Gmail message ids are
   * opaque hex-ish strings that do not survive Number() coercion, so the
   * gmail provider sends this string to the API verbatim when present;
   * uid stays the imap addressing key (and a legacy fallback). */
  providerMessageId?: string
}

/**
 * Delta-sync result (D2). The cursor is an opaque provider-private string:
 * gmail stores its history id (4.2), imap a snapshot of per-folder
 * folder_sync_state rows (4.3). `needsFullSync` tells the caller the
 * cursor was stale/invalid and a full sync must run first.
 */
export interface DeltaSyncResult {
  messages: NormalizedMessage[]
  nextCursor: string
  needsFullSync: boolean
}

export interface ConnectionTestResult {
  success: boolean
  message: string
  /** True when the failure was an authentication failure. */
  authError?: boolean
}

/**
 * Thrown by provider methods when the server rejects the credentials.
 * The account auth-error task (5.6) catches this to mark the account and
 * pause only that account's sync. Both providers throw the same class.
 */
export class ProviderAuthError extends Error {
  readonly accountType: AccountType
  readonly accountId: string

  constructor(accountId: string, accountType: AccountType, message: string) {
    super(message)
    this.name = "ProviderAuthError"
    this.accountId = accountId
    this.accountType = accountType
  }
}

/**
 * The seam every sync/compose/organization feature codes against (D2).
 * Threading semantics: callers pass refs/uids; providers resolve system
 * folders themselves. One instance per account; stateless enough to be
 * rebuilt cheaply by the factory.
 */
export interface EmailProvider {
  readonly accountId: string
  readonly type: AccountType

  // ---- Folders/labels ----

  /**
   * List folders mapped to the label model. Container (\NoSelect) folders
   * are filtered out; system roles are resolved server-side (RFC 6154
   * attributes with well-known-name fallback) and trusted here.
   */
  listFolders(): Promise<EmailFolder[]>

  // ---- Sync ----

  /**
   * Delta sync against a persisted cursor. NOT implemented in 4.1 —
   * the imap provider throws; 4.2 (gmail history) and 4.3 (imap
   * UIDVALIDITY + last UID) fill it in behind this signature.
   */
  deltaSync(cursor: string | null): Promise<DeltaSyncResult>

  /**
   * Fetch full messages (bodies + attachment metadata) from a folder.
   * imap: uidSet/last selectors; the gmail provider reinterprets them
   * (or bypasses this in favor of deltaSync) without breaking the shape.
   */
  fetchMessages(folder: string, query: FetchQuery): Promise<FetchMessagesResult>

  /**
   * Flags-only fetch (no bodies) for read/star reconciliation (D14).
   */
  fetchFlags(folder: string, query: FetchQuery): Promise<MessageFlags[]>

  // ---- Flags/labels (organization actions, task 10.x) ----

  /** Add/remove raw flags or keywords, e.g. ["\\Seen"], ["$Label1"]. */
  storeFlags(
    folder: string,
    uidSet: string,
    flags: string[],
    add: boolean
  ): Promise<void>

  /** Read/unread via \Seen. */
  markRead(refs: MessageRef[], read: boolean): Promise<void>

  /** Star/unstar via \Flagged (gmail: STARRED label). */
  markStarred(refs: MessageRef[], starred: boolean): Promise<void>

  /** Server-side labels (gmail). imap has none — a documented no-op. */
  addLabels(refs: MessageRef[], labelIds: string[]): Promise<void>

  /** Server-side labels (gmail). imap has none — a documented no-op. */
  removeLabels(refs: MessageRef[], labelIds: string[]): Promise<void>

  /** Archive = move to the \Archive folder (gmail: drop INBOX label). */
  archive(refs: MessageRef[]): Promise<void>

  /** Trash = move to the \Trash folder (gmail: add TRASH label). */
  trash(refs: MessageRef[]): Promise<void>

  /** Move messages between folders (imap) / labels (gmail). */
  moveToFolder(refs: MessageRef[], destinationFolder: string): Promise<void>

  /** Hard delete: imap EXPUNGE / gmail delete-forever. */
  deleteForever(refs: MessageRef[]): Promise<void>

  // ---- Reading ----

  /**
   * The message's raw RFC 822 source — transport headers plus body source,
   * exactly as stored server-side (design D6, task 1.2). Fetched on demand
   * (never cached, never persisted); the reading UI renders the string
   * inert (escaped plain text in the sandboxed frame). gmail: messages.get
   * with format=raw; imap: the BODY.PEEK[] full-message fetch via the
   * imap_fetch_source command.
   */
  getMessageSource(ref: MessageRef): Promise<string>

  // ---- Send ----

  sendMessage(input: SendEmailInput): Promise<SendEmailResult>

  /**
   * Upload a raw MIME message into a folder (imap APPEND) — sent-mail
   * filing and (later) server drafts. gmail inserts into the Sent label.
   */
  appendMessage(
    folder: string,
    raw: Uint8Array,
    flags?: string[]
  ): Promise<void>

  // ---- Connection ----

  testConnection(): Promise<ConnectionTestResult>

  // ---- Server-side auto-reply (Gmail / Microsoft) ----

  /**
   * Read the mailbox's vacation responder. Only Gmail and Microsoft
   * implement this; IMAP servers vary wildly (Sieve/ManageSieve), so the
   * optional method is absent there and callers surface that limitation.
   */
  getAutoReplySettings?(): Promise<AutoReplySettings>

  /** Replace the mailbox's vacation responder (same provider support). */
  setAutoReplySettings?(settings: AutoReplySettings): Promise<void>
}

/** Who receives an auto-reply. `organization` means "my domain only" on
 * Gmail and "internal only" on Microsoft (external audience none). */
export type AutoReplyAudience = "everyone" | "contacts" | "organization"

/**
 * Provider-agnostic vacation-responder settings. Times are unix seconds
 * (null = no schedule; both must be set or both null). `subject` is
 * honored by Gmail only — Microsoft Graph auto-replies have no subject
 * field and ignore it.
 */
export interface AutoReplySettings {
  enabled: boolean
  subject: string
  body: string
  startsAt: number | null
  endsAt: number | null
  audience: AutoReplyAudience
}
