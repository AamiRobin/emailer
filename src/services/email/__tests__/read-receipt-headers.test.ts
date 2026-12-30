import { describe, expect, it } from "vitest"

import { mapGmailMessage } from "../gmail-provider"
import { mapGraphMessage } from "../microsoft-graph-provider"
import { toNormalizedMessage } from "../imap-smtp-provider"

describe("Disposition-Notification-To ingestion", () => {
  it("maps the Gmail payload header", () => {
    const mapped = mapGmailMessage({
      id: "g-1",
      payload: {
        partId: "",
        mimeType: "text/plain",
        headers: [
          { name: "Subject", value: "Receipt please" },
          {
            name: "Disposition-Notification-To",
            value: "Alice <alice@example.net>",
          },
        ],
        body: { size: 0, data: "aGVsbG8" },
      },
    })
    expect(mapped.readReceiptTo).toBe("Alice <alice@example.net>")
  })

  it("maps the Graph internetMessageHeaders entry case-insensitively", () => {
    const mapped = mapGraphMessage({
      id: "graph-1",
      subject: "Receipt please",
      internetMessageHeaders: [
        {
          name: "disposition-notification-to",
          value: "Bob <bob@example.org>",
        },
      ],
    })
    expect(mapped.readReceiptTo).toBe("Bob <bob@example.org>")
  })

  it("maps the Rust IMAP field", () => {
    const mapped = toNormalizedMessage(
      {
        uid: 7,
        flags: [],
        dispositionNotificationTo: "Carol <carol@example.com>",
        from: [{ name: "Ada", email: "ada@example.com" }],
        to: [],
        cc: [],
        bcc: [],
        date: 1_700_000_000,
        size: 100,
        attachments: [],
      },
      "INBOX"
    )
    expect(mapped.readReceiptTo).toBe("Carol <carol@example.com>")
  })

  it("leaves readReceiptTo undefined when the header is absent", () => {
    expect(
      mapGmailMessage({
        id: "g-2",
        payload: { partId: "", mimeType: "text/plain", headers: [] },
      }).readReceiptTo
    ).toBeUndefined()
    expect(
      mapGraphMessage({ id: "graph-2", internetMessageHeaders: [] })
        .readReceiptTo
    ).toBeUndefined()
    expect(
      toNormalizedMessage(
        {
          uid: 8,
          flags: [],
          from: [],
          to: [],
          cc: [],
          bcc: [],
          date: 0,
          size: 0,
          attachments: [],
        },
        "INBOX"
      ).readReceiptTo
    ).toBeUndefined()
  })
})
