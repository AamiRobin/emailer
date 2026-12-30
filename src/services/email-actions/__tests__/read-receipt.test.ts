import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { insertAccount } from "../../db/accounts"
import { createTestExecutor, type TestExecutor } from "../../db/__tests__/test-executor"
import { createMessage, createThread } from "../../db/__tests__/fixtures"
import { updateMessage } from "../../db/messages"
import { buildMimeMessage } from "../../email/mime-builder"
import type { EmailProvider, SendEmailInput } from "../../email/types"
import {
  buildMdnMime,
  dispositionNotificationTarget,
  extractMailboxAddress,
  getReadReceiptDecision,
  recordReadReceiptDecision,
  sendReadReceipt,
} from "../read-receipt"

describe("read-receipt header parsing", () => {
  it("extracts the first mailbox address in common header shapes", () => {
    expect(extractMailboxAddress("Alice <alice@example.com>")).toBe(
      "alice@example.com"
    )
    expect(extractMailboxAddress("<bob@example.org>")).toBe("bob@example.org")
    expect(extractMailboxAddress("carol@example.net")).toBe("carol@example.net")
    expect(
      extractMailboxAddress('"Doe, Jane" <jane@example.com>, other@x.example')
    ).toBe("jane@example.com")
  })

  it("rejects malformed and header-injection values", () => {
    expect(extractMailboxAddress(null)).toBeNull()
    expect(extractMailboxAddress("")).toBeNull()
    expect(extractMailboxAddress("not-an-address")).toBeNull()
    expect(extractMailboxAddress("a@b")).toBeNull()
    expect(extractMailboxAddress("Alice <alice@example.com>\r\nBcc: x@y.z")).toBe(
      "alice@example.com"
    )
    expect(extractMailboxAddress("<bad\r\n@example.com>")).toBeNull()
  })

  it("reads the stored headers JSON case-insensitively", () => {
    expect(
      dispositionNotificationTarget(
        JSON.stringify({
          "Disposition-Notification-To": "Alice <alice@example.com>",
        })
      )
    ).toBe("alice@example.com")
    expect(
      dispositionNotificationTarget(
        JSON.stringify({ "list-unsubscribe": "<mailto:u@example.com>" })
      )
    ).toBeNull()
    expect(dispositionNotificationTarget("{not json")).toBeNull()
    expect(dispositionNotificationTarget(null)).toBeNull()
    expect(
      dispositionNotificationTarget(
        JSON.stringify({ "disposition-notification-to": 42 })
      )
    ).toBeNull()
  })
})

describe("buildMdnMime", () => {
  it("builds an RFC 8098 multipart/report disposition notification", () => {
    const now = new Date("2026-07-01T10:00:00Z")
    const built = buildMdnMime({
      account: { email: "me@example.com", displayName: "Me" },
      target: "Alice <alice@example.net>",
      originalSubject: "Quarterly report",
      originalMessageId: "<orig-1@example.net>",
      now,
      boundary: "test-boundary",
      messageId: "<mdn-1@example.com>",
    })
    expect(built.messageId).toBe("<mdn-1@example.com>")
    expect(built.mime).toContain("From: Me <me@example.com>\r\n")
    expect(built.mime).toContain("To: alice@example.net\r\n")
    expect(built.mime).toContain("Subject: Read: Quarterly report\r\n")
    expect(built.mime).toContain("Message-ID: <mdn-1@example.com>\r\n")
    expect(built.mime).toContain(
      "Content-Type: multipart/report; report-type=disposition-notification; boundary=\"test-boundary\"\r\n"
    )
    expect(built.mime).toContain("Content-Type: message/disposition-notification\r\n")
    expect(built.mime).toContain("Reporting-UA: Emailer\r\n")
    expect(built.mime).toContain("Final-Recipient: rfc822; me@example.com\r\n")
    expect(built.mime).toContain("Original-Message-ID: <orig-1@example.net>\r\n")
    expect(built.mime).toContain(
      "Disposition: manual-action/MDN-sent-manually; displayed\r\n"
    )
    expect(built.mime).toContain("--test-boundary--\r\n")
    expect(built.mime).toContain("Your message was displayed on")
  })

  it("sanitizes subjects and omits a missing Original-Message-ID", () => {
    const built = buildMdnMime({
      account: { email: "me@example.com" },
      target: "alice@example.net",
      originalSubject: "Hi\r\nBcc: evil@example.com",
      originalMessageId: null,
      boundary: "b",
      messageId: "<m@example.com>",
    })
    expect(built.mime).toContain("Subject: Read: Hi Bcc: evil@example.com\r\n")
    expect(built.mime).not.toContain("Original-Message-ID")
  })

  it("rejects an invalid target", () => {
    expect(() =>
      buildMdnMime({
        account: { email: "me@example.com" },
        target: "not-an-address",
        originalSubject: null,
        originalMessageId: null,
      })
    ).toThrow(/valid email/)
  })
})

describe("requestReadReceipt MIME header", () => {
  it("adds Disposition-Notification-To naming the From identity", () => {
    const built = buildMimeMessage({
      from: { name: "Me", email: "me@example.com" },
      fromAlias: { name: "Alias", email: "alias@example.com" },
      to: [{ email: "bob@example.com" }],
      subject: "Hello",
      textBody: "Hi",
      requestReadReceipt: true,
    })
    expect(built.mime).toContain(
      "Disposition-Notification-To: Alias <alias@example.com>\r\n"
    )
    const without = buildMimeMessage({
      from: { email: "me@example.com" },
      to: [{ email: "bob@example.com" }],
      subject: "Hello",
      textBody: "Hi",
    })
    expect(without.mime).not.toContain("Disposition-Notification-To")
  })
})

describe("read receipt store and send flow", () => {
  let executor: TestExecutor
  let accountId: string
  let threadId: string

  beforeEach(async () => {
    executor = createTestExecutor()
    const account = await insertAccount(executor, {
      type: "gmail",
      email: "me@example.com",
    })
    accountId = account.id
    threadId = await createThread(executor, accountId, {
      subject: "Receipt test",
    })
  })

  afterEach(() => {
    executor.close()
  })

  async function seedRequestedMessage(headers: string | null): Promise<string> {
    const messageId = await createMessage(executor, {
      threadId,
      accountId,
      date: 1_700_000_000,
      subject: "Receipt test",
      fromName: "Alice",
      fromAddress: "alice@example.net",
      isRead: false,
    })
    await updateMessage(executor, messageId, {
      bodyText: "hello",
      bodyHtml: "<p>hello</p>",
      ...(headers ? { headers } : {}),
    })
    await executor.execute(
      "UPDATE messages SET message_id_header = $1 WHERE id = $2",
      ["<orig-1@example.net>", messageId]
    )
    return messageId
  }

  it("records and updates a decision per message", async () => {
    const messageId = await seedRequestedMessage(null)
    expect(await getReadReceiptDecision(executor, messageId)).toBeNull()
    await recordReadReceiptDecision(executor, messageId, "declined")
    expect(await getReadReceiptDecision(executor, messageId)).toBe("declined")
    await recordReadReceiptDecision(executor, messageId, "sent")
    expect(await getReadReceiptDecision(executor, messageId)).toBe("sent")
  })

  it("sends an MDN through the provider and records the sent decision", async () => {
    const messageId = await seedRequestedMessage(
      JSON.stringify({
        "disposition-notification-to": "Alice <alice@example.net>",
      })
    )
    const sendMessage = vi.fn(async (input: SendEmailInput) => {
      void input
      return { messageId: "x" }
    })
    const provider = { sendMessage } as unknown as EmailProvider

    await sendReadReceipt(executor, accountId, messageId, {
      provider,
      now: new Date("2026-07-01T10:00:00Z"),
    })

    expect(sendMessage).toHaveBeenCalledTimes(1)
    const input = sendMessage.mock.calls[0]![0]
    expect(input.to).toEqual([{ email: "alice@example.net" }])
    expect(input.from.email).toBe("me@example.com")
    expect(input.rawMime).toContain(
      "Disposition: manual-action/MDN-sent-manually; displayed"
    )
    expect(input.rawMime).toContain("Original-Message-ID:")
    expect(await getReadReceiptDecision(executor, messageId)).toBe("sent")
  })

  it("refuses a message that did not request a receipt", async () => {
    const messageId = await seedRequestedMessage(null)
    const provider = {
      sendMessage: vi.fn(),
    } as unknown as EmailProvider

    await expect(
      sendReadReceipt(executor, accountId, messageId, { provider })
    ).rejects.toThrow(/did not request/)
    expect(provider.sendMessage).not.toHaveBeenCalled()
    expect(await getReadReceiptDecision(executor, messageId)).toBeNull()
  })

  it("records nothing when the provider send fails", async () => {
    const messageId = await seedRequestedMessage(
      JSON.stringify({
        "disposition-notification-to": "alice@example.net",
      })
    )
    const provider = {
      sendMessage: vi.fn(async () => {
        throw new Error("SMTP rejected")
      }),
    } as unknown as EmailProvider

    await expect(
      sendReadReceipt(executor, accountId, messageId, { provider })
    ).rejects.toThrow("SMTP rejected")
    expect(await getReadReceiptDecision(executor, messageId)).toBeNull()
  })
})
