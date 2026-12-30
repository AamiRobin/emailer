use serde::{Deserialize, Serialize};

/// Transport security used for the IMAP connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    /// Implicit TLS, typically port 993.
    Tls,
    /// Plain connect, then upgrade via the STARTTLS command, typically port 143.
    Starttls,
    /// No encryption. Dev/testing only — credentials travel in clear text.
    None,
}

impl Security {
    pub fn as_str(&self) -> &'static str {
        match self {
            Security::Tls => "tls",
            Security::Starttls => "starttls",
            Security::None => "none",
        }
    }
}

/// Explicit per-call connection parameters (stateless: connect, work, logout).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapParams {
    pub host: String,
    pub port: u16,
    pub security: Security,
    pub username: String,
    pub password: String,
    /// Reserved for the TS wire contract. Deserialized so old settings rows
    /// do not break, but IGNORED at runtime: certificate and hostname
    /// verification stay on unconditionally (see `build_tls_connector`).
    /// A local mail bridge must present a valid certificate.
    #[serde(default)]
    pub accept_invalid_certs: bool,
}

/// Special-use role of a folder (RFC 6154), resolved from LIST attributes
/// with a well-known-name fallback.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderRole {
    Inbox,
    Sent,
    Drafts,
    Trash,
    Junk,
    Archive,
    All,
    Flagged,
}

impl FolderRole {
    /// The RFC 6154 attribute string for this role ("\Sent" etc.).
    /// INBOX has no attribute; it is identified by the reserved name "INBOX".
    pub fn as_attribute(&self) -> &'static str {
        match self {
            FolderRole::Inbox => "\\Inbox",
            FolderRole::Sent => "\\Sent",
            FolderRole::Drafts => "\\Drafts",
            FolderRole::Trash => "\\Trash",
            FolderRole::Junk => "\\Junk",
            FolderRole::Archive => "\\Archive",
            FolderRole::All => "\\All",
            FolderRole::Flagged => "\\Flagged",
        }
    }
}

/// A mailbox returned by LIST.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapFolder {
    /// Full mailbox path exactly as the server reports it (IMAP-modified UTF-7).
    pub name: String,
    /// Hierarchy delimiter ("/" for most servers, "." for others; "" when flat).
    pub delimiter: String,
    /// False when the server marks the mailbox \NoSelect (cannot be SELECTed).
    pub selectable: bool,
    /// Resolved special-use role, if any.
    pub role: Option<FolderRole>,
}

/// A parsed email address.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapAddress {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// Attachment metadata. Content bytes are fetched separately (future task)
/// using `part_id` (the IMAP MIME section path, e.g. "1.2") and `uid`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapAttachment {
    pub part_id: String,
    pub filename: String,
    pub mime_type: String,
    pub size: u32,
    pub content_id: Option<String>,
    /// True when Content-Disposition is inline (e.g. embedded cid images).
    pub is_inline: bool,
}

/// A parsed message. Bodies are decoded text/html; no raw attachment bytes.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapMessage {
    pub uid: u32,
    pub flags: Vec<String>,
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    /// Space-separated References chain, newest last.
    pub references: Option<String>,
    /// `List-Unsubscribe` header value, verbatim (RFC 2369) — the TS side
    /// (security/unsubscribe.ts) owns the grammar. None when absent.
    pub list_unsubscribe: Option<String>,
    /// `List-Unsubscribe-Post` header value, verbatim (RFC 8058, one-click
    /// = "List-Unsubscribe=One-Click"). None when absent.
    pub list_unsubscribe_post: Option<String>,
    /// `Disposition-Notification-To` header value, verbatim (RFC 8098 read
    /// receipt request). None when absent.
    pub disposition_notification_to: Option<String>,
    /// "high" or "low" parsed from the Importance / X-Priority headers;
    /// None when normal or absent. Drives the thread-list importance mark.
    pub importance: Option<String>,
    /// Consolidated SPF/DKIM/DMARC verdicts from the message's
    /// `Authentication-Results` headers (task 2.1, design D10), compact
    /// "spf=pass;dkim=fail;dmarc=none" — see `auth_results::parse_auth_results`
    /// for the format and the worst-wins consolidation rule. None when the
    /// message carries no such header (spec: no headers → no badge).
    pub auth_results: Option<String>,
    pub subject: Option<String>,
    pub from: Vec<ImapAddress>,
    pub to: Vec<ImapAddress>,
    pub cc: Vec<ImapAddress>,
    pub bcc: Vec<ImapAddress>,
    /// Date header as a unix timestamp (seconds), falling back to INTERNALDATE, else 0.
    pub date: i64,
    pub text_body: Option<String>,
    pub html_body: Option<String>,
    /// Size of the raw RFC 822 source in octets.
    pub size: u32,
    pub attachments: Vec<ImapAttachment>,
}

/// Outcome of one IMAP IDLE wait (RFC 2177).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IdleWaitStatus {
    /// The server announced a mailbox change (EXISTS/EXPUNGE/RECENT/…).
    Changed,
    /// The wait window elapsed with no server data — reconnect and re-IDLE.
    Timeout,
    /// The frontend asked to stop waiting (or the sender was dropped).
    Cancelled,
    /// The server does not advertise IDLE — the caller falls back to polling.
    Unsupported,
}

/// Snapshot of the selected mailbox state (from SELECT).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderStatus {
    pub uid_validity: u32,
    pub uid_next: u32,
    pub exists: u32,
    pub unseen: u32,
    /// CONDSTORE (RFC 7162) mailbox mod-sequence — Some only when the
    /// folder was selected with the (CONDSTORE) parameter and the server
    /// supports it; null otherwise (flag-consistency falls back to a
    /// window re-scan, D14).
    #[serde(default)]
    pub highest_modseq: Option<u64>,
}

/// Result of fetching messages from a folder.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResult {
    pub messages: Vec<ImapMessage>,
    pub folder_status: FolderStatus,
}

/// Flags for a single message (flags-only fetch, no bodies).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UidFlags {
    pub uid: u32,
    pub flags: Vec<String>,
}

/// Changed-since (CONDSTORE) flags fetch: every message whose mod-sequence
/// is greater than the requested one, plus the folder status carrying the
/// new HIGHESTMODSEQ cursor (RFC 7162, design D14).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlagsChangedResult {
    pub flags: Vec<UidFlags>,
    pub folder_status: FolderStatus,
}

/// Summary returned by a successful connection test.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub host: String,
    pub port: u16,
    pub security: String,
    pub capabilities: Vec<String>,
    pub folder_count: usize,
}
