//! EML/mbox import parsing (task 19.3, data-portability spec "Import EML
//! and mbox"). The webview hands over a user-picked absolute path; this
//! module reads and parses the bytes Rust-side and returns fully decoded
//! messages (headers, bodies, attachment content, and the RAW RFC 822
//! source per entry) so the TS importer never re-parses MIME and the
//! optional server upload can transmit the original bytes verbatim.
//!
//! File access deliberately uses `std::fs` instead of the plugin-fs
//! commands: the paths arrive from the native open dialog (user consent),
//! and reading here avoids shipping potentially-huge mbox bytes through
//! the JSON bridge just to hand them back for parsing. Because the
//! commands read with full process privileges, every path is gated on
//! the app's fs runtime scope (`fs_scope().is_allowed`) — the dialog
//! plugin registers its picks there, so user-chosen files import while
//! an arbitrary absolute path handed over the bridge is denied.
//!
//! Single EML: one file, one message — a parse failure is the file's
//! error. mbox: framed entries are split by mail-parser's own
//! `mailbox::mbox::MessageIterator` (the exact inverse of the exporter's
//! mboxrd escaping — one `>` stripped from `>*From ` line starts, `From `
//! separators recognized at line starts), and each entry parses
//! independently: a corrupt/non-mail entry becomes a per-entry error and
//! never aborts the batch (spec "Safe failure and integrity").

use mail_parser::mailbox::mbox::MessageIterator;
use serde::Serialize;

use crate::imap::client::{
    build_section_map, encode_base64, extract_part_bytes, parse_raw_message,
    part_index_for_section,
};
use crate::imap::types::{ImapAddress, ImapAttachment, ImapMessage};

/// One decoded attachment: metadata plus its true binary content
/// (mail-parser has undone the transfer encoding), base64 for the JSON
/// bridge (the D15 convention — no byte arrays over the wire).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedAttachment {
    pub filename: Option<String>,
    pub content_type: String,
    pub content_id: Option<String>,
    pub is_inline: bool,
    pub size: u32,
    /// Decoded content, standard base64. Empty when the part's bytes were
    /// unreachable (orphan MIME part — kept as an empty part rather than
    /// dropped, mirroring the exporter's cache-miss behavior).
    pub base64_bytes: String,
}

/// One fully parsed importable message. Mirrors the fields the TS sync
/// engines persist (message-id forms are the parser's canonical bracketed
/// `<id>`; date falls back to the mbox separator time, else 0), plus the
/// raw source for faithful server upload.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedEml {
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    /// Space-separated ancestor chain, oldest first.
    pub references: Option<String>,
    /// `List-Unsubscribe` value, verbatim (task 18.3, D13); None when absent.
    pub list_unsubscribe: Option<String>,
    /// `List-Unsubscribe-Post` value, verbatim; None when absent.
    pub list_unsubscribe_post: Option<String>,
    /// `Disposition-Notification-To` value, verbatim (RFC 8098 read
    /// receipt request); None when absent.
    pub disposition_notification_to: Option<String>,
    /// "high" | "low" parsed from Importance / X-Priority; None when normal.
    pub importance: Option<String>,
    pub subject: Option<String>,
    pub from: Vec<ImapAddress>,
    pub to: Vec<ImapAddress>,
    pub cc: Vec<ImapAddress>,
    pub bcc: Vec<ImapAddress>,
    /// Date header as unix seconds (fallback mbox separator time, else 0).
    pub date: i64,
    pub text_body: Option<String>,
    pub html_body: Option<String>,
    pub attachments: Vec<ImportedAttachment>,
    /// Size of the raw source in octets.
    pub size: u32,
    /// The message's RFC 822 source, standard base64 — uploaded verbatim
    /// when the user opts into server upload (no reconstruction).
    pub raw_base64: String,
}

/// One mbox entry outcome: `error` is None on success, or the entry's own
/// failure text (parse refused / non-mail content) with `message` None —
/// a bad entry never aborts the file's remaining entries.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MboxEntryResult {
    /// 0-based position in the mbox (framing order).
    pub index: usize,
    pub error: Option<String>,
    pub message: Option<ParsedEml>,
}

/// Parse one RFC 822 byte slice into a [`ParsedEml`], decoding attachment
/// content bytes. Reuses the IMAP sync parser for every header/body
/// projection (identical Message-ID bracketing, references join and date
/// fallback semantics) and reads the bytes back out of a second parse —
/// the exporter's `extract_part_bytes` seam.
fn parse_eml_bytes(raw: &[u8], internal_date: Option<i64>) -> Result<ParsedEml, String> {
    let message: ImapMessage = parse_raw_message(raw, 0, Vec::new(), internal_date)?;

    // The crate's parser is deliberately lenient (a header-less blob can
    // still yield a body part), so "parsed" alone does not mean mail.
    // Require the minimal identity a message can be displayed and filed
    // with — a subject or participant header — and refuse everything else
    // as non-mail content (per-entry error, spec "Safe failure and
    // integrity"). The date is deliberately excluded: it falls back to the
    // mbox separator time, which every entry carries.
    if message.subject.is_none()
        && message.from.is_empty()
        && message.to.is_empty()
        && message.cc.is_empty()
    {
        return Err("no subject or participant header found — not an RFC 822 message".to_string());
    }

    // Second parse for attachment bytes only: the sync parser carries no
    // content, and the crate's parse is cheap relative to the import.
    let parser = mail_parser::MessageParser::default();
    let parsed = parser
        .parse(raw)
        .ok_or_else(|| "failed to parse MIME message".to_string())?;
    let section_map = build_section_map(&parsed);

    let attachments = message
        .attachments
        .iter()
        .map(|attachment| imported_attachment(&parsed, &section_map, attachment))
        .collect();

    Ok(ParsedEml {
        message_id: message.message_id,
        in_reply_to: message.in_reply_to,
        references: message.references,
        list_unsubscribe: message.list_unsubscribe,
        list_unsubscribe_post: message.list_unsubscribe_post,
        disposition_notification_to: message.disposition_notification_to,
        importance: message.importance,
        subject: message.subject,
        from: message.from,
        to: message.to,
        cc: message.cc,
        bcc: message.bcc,
        date: message.date,
        text_body: message.text_body,
        html_body: message.html_body,
        attachments,
        size: message.size,
        raw_base64: encode_base64(raw),
    })
}

/// Decode one attachment's content (empty when its section path cannot be
/// located — see [`ImportedAttachment::base64_bytes`]).
fn imported_attachment(
    parsed: &mail_parser::Message<'_>,
    section_map: &std::collections::BTreeMap<usize, String>,
    attachment: &ImapAttachment,
) -> ImportedAttachment {
    let base64_bytes = part_index_for_section(section_map, &attachment.part_id)
        .and_then(|part_idx| extract_part_bytes(parsed, part_idx).ok())
        .map(|bytes| encode_base64(&bytes))
        .unwrap_or_default();
    ImportedAttachment {
        filename: Some(attachment.filename.clone()),
        content_type: attachment.mime_type.clone(),
        content_id: attachment.content_id.clone(),
        is_inline: attachment.is_inline,
        size: attachment.size,
        base64_bytes,
    }
}

/// Split mbox bytes into framed entries and parse each independently.
/// Non-mail/corrupt entries surface as per-entry errors; the file-level
/// framing (unreadable separator garbage before the first `From ` line)
/// is tolerated by the iterator.
fn parse_mbox_bytes(raw: &[u8]) -> Vec<MboxEntryResult> {
    let mut entries = Vec::new();
    for (index, entry) in MessageIterator::new(raw).enumerate() {
        let result = match entry {
            Err(error) => Err(format!("mbox entry {}: {error}", index + 1)),
            Ok(entry) => parse_eml_bytes(
                entry.contents(),
                i64::try_from(entry.internal_date()).ok(),
            ),
        };
        match result {
            Ok(message) => entries.push(MboxEntryResult {
                index,
                error: None,
                message: Some(message),
            }),
            Err(error) => entries.push(MboxEntryResult {
                index,
                error: Some(error),
                message: None,
            }),
        }
    }
    entries
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Hard ceiling for one imported file. Parsing keeps the raw bytes plus
/// per-entry decoded bodies and base64 copies in memory (~2.3x the file
/// size), so an unbounded read is an OOM primitive — even user-picked
/// files deserve a cap. 1 GiB comfortably covers real archives.
const MAX_IMPORT_FILE_BYTES: u64 = 1024 * 1024 * 1024;

/// Trust-boundary check for a path handed over from the webview: the
/// command reads any absolute path with process privileges, so require the
/// extension the picker advertises and a sane size before touching disk.
/// (A compromised webview must not turn these commands into arbitrary
/// file reads of, say, `~/.ssh/id_rsa`.)
fn read_import_file(path: &std::path::Path) -> Result<Vec<u8>, String> {
    use std::io::Read;

    let sym_meta = std::fs::symlink_metadata(path)
        .map_err(|error| format!("could not stat {}: {error}", path.display()))?;
    if !sym_meta.is_file() {
        return Err(format!("not a regular file: {}", path.display()));
    }
    let file = std::fs::File::open(path)
        .map_err(|error| format!("could not open {}: {error}", path.display()))?;
    let metadata = file
        .metadata()
        .map_err(|error| format!("could not stat {}: {error}", path.display()))?;
    if !metadata.is_file() {
        return Err(format!("not a regular file: {}", path.display()));
    }
    if metadata.len() > MAX_IMPORT_FILE_BYTES {
        return Err(format!(
            "file is {} bytes; the import limit is {MAX_IMPORT_FILE_BYTES} bytes",
            metadata.len()
        ));
    }
    let mut raw = Vec::new();
    file.take(MAX_IMPORT_FILE_BYTES + 1)
        .read_to_end(&mut raw)
        .map_err(|error| format!("could not read {}: {error}", path.display()))?;
    if raw.len() as u64 > MAX_IMPORT_FILE_BYTES {
        return Err(format!(
            "file exceeds the import limit of {MAX_IMPORT_FILE_BYTES} bytes"
        ));
    }
    Ok(raw)
}

fn validate_import_path(path: &std::path::Path, expected_ext: &str) -> Result<std::path::PathBuf, String> {
    let is_expected = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(expected_ext));
    if !is_expected {
        return Err(format!("not a .{expected_ext} file: {}", path.display()));
    }
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|error| format!("could not stat {}: {error}", path.display()))?;
    if !metadata.is_file() {
        return Err(format!("not a regular file: {}", path.display()));
    }
    if metadata.len() > MAX_IMPORT_FILE_BYTES {
        return Err(format!(
            "file is {} bytes; the import limit is {MAX_IMPORT_FILE_BYTES} bytes",
            metadata.len()
        ));
    }
    Ok(path.to_path_buf())
}

/// The fs-scope gate: only paths the app's fs runtime scope knows about
/// (the open dialog registers its picks there — user consent) may be
/// read. A compromised webview passing an arbitrary absolute path is
/// denied BEFORE any disk access, extension and size checks aside.
fn ensure_fs_allowed<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    path: &std::path::Path,
) -> Result<std::path::PathBuf, String> {
    use tauri_plugin_fs::FsExt;
    let sym_meta = std::fs::symlink_metadata(path)
        .map_err(|error| format!("could not stat {}: {error}", path.display()))?;
    if sym_meta.file_type().is_symlink() {
        return Err("symlinks are not permitted for mail import".to_string());
    }
    let canon = std::fs::canonicalize(path)
        .map_err(|error| format!("path unavailable: {error}"))?;
    if app.fs_scope().is_allowed(&canon) {
        Ok(canon)
    } else {
        Err(format!(
            "path is outside the app's file access scope: {}",
            path.display()
        ))
    }
}

/// Parse one `.eml` file. The whole file is the message; any parse failure
/// is the file's error (the TS importer reports it per file). `app` is
/// injected by Tauri (never crosses the bridge) and carries the fs scope
/// the path is gated on.
#[tauri::command]
pub async fn parse_eml_file<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: String,
) -> Result<ParsedEml, String> {
    // Blocking read + parse run on spawn_blocking so large imports never
    // tie up async IO workers or the UI thread.
    let canon = ensure_fs_allowed(&app, std::path::Path::new(&path))?;
    tokio::task::spawn_blocking(move || {
        let path = validate_import_path(&canon, "eml")?;
        let raw = read_import_file(&path)?;
        parse_eml_bytes(&raw, None)
    })
    .await
    .map_err(|error| format!("import task failed: {error}"))?
}

/// Parse one mbox file into per-entry outcomes. Only an unreadable FILE is
/// a command error; unreadable ENTRIES are reported inside the result.
/// The fs-scope gate matches [`parse_eml_file`].
#[tauri::command]
pub async fn parse_mbox_file<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: String,
) -> Result<Vec<MboxEntryResult>, String> {
    let canon = ensure_fs_allowed(&app, std::path::Path::new(&path))?;
    tokio::task::spawn_blocking(move || {
        let path = validate_import_path(&canon, "mbox")?;
        let raw = read_import_file(&path)?;
        Ok(parse_mbox_bytes(&raw))
    })
    .await
    .map_err(|error| format!("import task failed: {error}"))?
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    const EML_WITH_ATTACHMENT: &[u8] = b"From: Alice Example <alice@example.com>\r\n\
To: bob@example.com\r\n\
Cc: Carol <carol@example.net>\r\n\
Subject: =?utf-8?q?Quarterly_report?=\r\n\
Date: Tue, 14 Nov 2023 22:13:20 +0000\r\n\
Message-ID: <report-1@example.com>\r\n\
MIME-Version: 1.0\r\n\
Content-Type: multipart/mixed; boundary=\"outer\"\r\n\
\r\n\
--outer\r\n\
Content-Type: text/plain; charset=UTF-8\r\n\
Content-Transfer-Encoding: quoted-printable\r\n\
\r\n\
Hello Bob,=0A\
attached is the report.\r\n\
--outer\r\n\
Content-Type: application/pdf; name=\"report.pdf\"\r\n\
Content-Disposition: attachment; filename=\"report.pdf\"\r\n\
Content-Transfer-Encoding: base64\r\n\
\r\n\
JVBERi0xLjQK\r\n\
--outer--\r\n";

    #[test]
    fn parses_eml_headers_bodies_and_attachment_bytes() {
        let parsed = parse_eml_bytes(EML_WITH_ATTACHMENT, None).expect("fixture parses");

        assert_eq!(parsed.message_id.as_deref(), Some("<report-1@example.com>"));
        assert_eq!(parsed.subject.as_deref(), Some("Quarterly report"));
        assert_eq!(parsed.date, 1_700_000_000);
        assert_eq!(parsed.from.len(), 1);
        assert_eq!(parsed.from[0].name.as_deref(), Some("Alice Example"));
        assert_eq!(parsed.from[0].email.as_deref(), Some("alice@example.com"));
        assert_eq!(
            parsed.to.iter().map(|a| a.email.as_deref()).collect::<Vec<_>>(),
            vec![Some("bob@example.com")]
        );
        assert_eq!(
            parsed.cc.iter().map(|a| a.email.as_deref()).collect::<Vec<_>>(),
            vec![Some("carol@example.net")]
        );
        // Quoted-printable body decoded.
        assert_eq!(
            parsed.text_body.as_deref(),
            Some("Hello Bob,\nattached is the report.")
        );
        // body_html is derived from the text part (the crate's accessor
        // semantics — the sync engine sees the same).
        assert!(parsed.html_body.is_some());

        let attachments = &parsed.attachments;
        assert_eq!(attachments.len(), 1);
        assert_eq!(attachments[0].filename.as_deref(), Some("report.pdf"));
        assert_eq!(attachments[0].content_type, "application/pdf");
        assert!(!attachments[0].is_inline);
        // base64 payload decodes to the PDF magic bytes.
        assert_eq!(attachments[0].base64_bytes, "JVBERi0xLjQK");

        // The raw source rides along, base64 of the exact input bytes.
        assert_eq!(parsed.size, EML_WITH_ATTACHMENT.len() as u32);
        assert_eq!(parsed.raw_base64, encode_base64(EML_WITH_ATTACHMENT));
    }

    #[test]
    fn rejects_non_mail_eml_content() {
        assert!(parse_eml_bytes(b"this is not a mail message\n", None).is_err());
        assert!(parse_eml_bytes(b"", None).is_err());
        // A bare date header is not identity enough.
        assert!(parse_eml_bytes(b"Date: Tue, 14 Nov 2023 22:13:20 +0000\n\nprose\n", None).is_err());
    }

    /// Two well-formed messages separated by `From ` lines, plus one entry
    /// that is plain prose (no header block — the parser refuses it).
    const MBOX_TWO_OK_ONE_BAD: &[u8] = b"From alice@example.com Tue Nov 14 22:13:20 2023\n\
From: alice@example.com\n\
To: bob@example.com\n\
Subject: First\n\
Date: Tue, 14 Nov 2023 22:13:20 +0000\n\
Message-ID: <m-1@example.com>\n\
\n\
Body one escaped next line\n\
>From the depths\n\
\n\
From bob@example.com Wed Nov 15 10:00:00 2023\n\
not a message, just some notes\n\
\n\
From alice@example.com Thu Nov 16 08:30:00 2023\n\
From: alice@example.com\n\
Subject: Second\n\
Date: Thu, 16 Nov 2023 08:30:00 +0000\n\
Message-ID: <m-2@example.com>\n\
\n\
Body two\n\
\n";

    #[test]
    fn parses_mbox_per_entry_and_reports_the_bad_one() {
        let entries = parse_mbox_bytes(MBOX_TWO_OK_ONE_BAD);

        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].index, 0);
        assert_eq!(entries[0].error, None);
        let first = entries[0].message.as_ref().expect("first parses");
        assert_eq!(first.message_id.as_deref(), Some("<m-1@example.com>"));
        assert_eq!(first.subject.as_deref(), Some("First"));
        // mboxrd un-escaping: the exporter's `>From ` gained one `>` back.
        // The framing blank line before the next separator stays part of
        // the source (harmless — APPEND/uploads and re-parsing accept it).
        assert_eq!(
            first.text_body.as_deref(),
            Some("Body one escaped next line\nFrom the depths\n\n")
        );

        assert!(entries[1].message.is_none());
        assert!(entries[1]
            .error
            .as_deref()
            .expect("bad entry carries an error")
            .contains("not an RFC 822 message"));
        let second = entries[2].message.as_ref().expect("third parses");
        assert_eq!(second.message_id.as_deref(), Some("<m-2@example.com>"));
        assert_eq!(second.subject.as_deref(), Some("Second"));
        // The Date header wins; the separator time (Thu Nov 16 08:30:00
        // 2023 = 1_700_123_400) is only parse_raw_message's fallback.
        assert_eq!(second.date, 1_700_123_400);
    }

    #[test]
    fn parses_empty_and_separatorless_mbox_into_no_entries() {
        assert!(parse_mbox_bytes(b"").is_empty());
        assert!(parse_mbox_bytes(b"preamble without any From line\n").is_empty());
    }

    #[test]
    fn import_path_guard_rejects_wrong_extension_and_missing_files() {
        use std::path::Path;
        // Wrong/absent extension: rejected before any disk access, so
        // arbitrary paths like /etc/passwd never reach std::fs::read.
        assert!(validate_import_path(Path::new("/etc/passwd"), "eml").is_err());
        assert!(validate_import_path(Path::new("/home/u/.ssh/id_rsa"), "mbox").is_err());
        assert!(validate_import_path(Path::new("no-extension"), "eml").is_err());
        // Correct extension but no such file: the stat step errors.
        let missing = std::env::temp_dir().join("emailer-import-guard-missing.mbox");
        let _ = std::fs::remove_file(&missing);
        assert!(validate_import_path(&missing, "mbox").is_err());
    }

    #[test]
    fn import_path_guard_accepts_matching_extension_case_insensitively() {
        let file = std::env::temp_dir().join("emailer-import-guard.EML");
        std::fs::write(&file, b"From: a@example.com\n\nbody\n").expect("write temp file");
        assert!(validate_import_path(&file, "eml").is_ok());
        // The eml command's extension gate accepts .mbox paths only for
        // the mbox command.
        assert!(validate_import_path(&file, "mbox").is_err());
        let _ = std::fs::remove_file(&file);
    }

    /// A mock app WITH the fs plugin, so its runtime scope exists.
    fn scoped_app() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .plugin(tauri_plugin_fs::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app with the fs plugin builds")
    }

    #[tokio::test]
    async fn import_reads_are_gated_on_the_fs_scope() {
        use tauri_plugin_fs::FsExt;
        let app = scoped_app();
        let file = std::env::temp_dir().join("emailer-import-scope.eml");
        std::fs::write(&file, EML_WITH_ATTACHMENT).expect("write temp file");
        let path = file.to_str().unwrap().to_string();

        // A path that is merely ARGUED over the bridge (right extension,
        // real file) is not in the scope: denied before any read.
        let error = parse_eml_file(app.handle().clone(), path.clone())
            .await
            .expect_err("out-of-scope path is denied");
        assert!(error.contains("scope"), "{error}");

        // The dialog registers its picks into exactly this scope; once
        // registered, the import parses.
        app.handle()
            .fs_scope()
            .allow_file(&file)
            .expect("register the dialog pick");
        let parsed = parse_eml_file(app.handle().clone(), path)
            .await
            .expect("in-scope path parses");
        assert_eq!(parsed.message_id.as_deref(), Some("<report-1@example.com>"));

        let _ = std::fs::remove_file(&file);
    }

    #[cfg(unix)]
    #[test]
    fn import_helpers_reject_symlinks() {
        let dir = std::env::temp_dir().join(format!(
            "emailer-mail-import-symlink-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let target = dir.join("real.eml");
        std::fs::write(&target, b"From: a@b.c\r\n\r\nhi\r\n").expect("write target");
        let link = dir.join("link.eml");
        std::os::unix::fs::symlink(&target, &link).expect("create symlink");

        assert!(validate_import_path(&link, "eml").is_err());
        assert!(read_import_file(&link).is_err());
        assert!(validate_import_path(&target, "eml").is_ok());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
