import { describe, expect, it } from "vitest"

import { buildMimeMessage } from "../mime-builder"
import { parseImportanceHeaders, normalizeImportance } from "../importance"
import { mapGmailMessage } from "../gmail-provider"
import { mapGraphMessage } from "../microsoft-graph-provider"
import { toNormalizedMessage } from "../imap-smtp-provider"

describe("parseImportanceHeaders", () => {
  it("maps Importance high/low/normal and shorthand digits", () => {
    expect(parseImportanceHeaders("High")).toBe("high")
    expect(parseImportanceHeaders("LOW")).toBe("low")
    expect(parseImportanceHeaders("normal")).toBeUndefined()
    expect(parseImportanceHeaders("1")).toBe("high")
    expect(parseImportanceHeaders("5")).toBe("low")
  })

  it("falls back to X-Priority digits when Importance is absent or normal", () => {
    expect(parseImportanceHeaders(null, "1 (Highest)")).toBe("high")
    expect(parseImportanceHeaders("normal", "2")).toBe("high")
    expect(parseImportanceHeaders(null, "4 (Low)")).toBe("low")
    expect(parseImportanceHeaders(null, "5 (Lowest)")).toBe("low")
    expect(parseImportanceHeaders(null, "3 (Normal)")).toBeUndefined()
    expect(parseImportanceHeaders("unknown", "3")).toBeUndefined()
    expect(parseImportanceHeaders(null, null)).toBeUndefined()
  })

  it("normalizes stored/wire values", () => {
    expect(normalizeImportance(" HIGH ")).toBe("high")
    expect(normalizeImportance("low")).toBe("low")
    expect(normalizeImportance("normal")).toBeUndefined()
    expect(normalizeImportance(null)).toBeUndefined()
  })
})

describe("outgoing importance headers", () => {
  const base = {
    from: { email: "me@example.com" },
    to: [{ email: "you@example.com" }],
    subject: "Hi",
    textBody: "body",
  }

  it("adds Importance and X-Priority for high and low, and nothing for normal", () => {
    const high = buildMimeMessage({ ...base, importance: "high" }).mime
    expect(high).toContain("Importance: high\r\n")
    expect(high).toContain("X-Priority: 1 (Highest)\r\n")
    const low = buildMimeMessage({ ...base, importance: "low" }).mime
    expect(low).toContain("Importance: low\r\n")
    expect(low).toContain("X-Priority: 5 (Lowest)\r\n")
    const normal = buildMimeMessage(base).mime
    expect(normal).not.toContain("Importance:")
    expect(normal).not.toContain("X-Priority:")
  })
})

describe("incoming importance mapping", () => {
  it("maps Gmail, Graph and IMAP headers to high/low", () => {
    expect(
      mapGmailMessage({
        id: "g-1",
        payload: {
          partId: "",
          mimeType: "text/plain",
          headers: [{ name: "Importance", value: "High" }],
        },
      }).importance
    ).toBe("high")

    expect(
      mapGraphMessage({
        id: "graph-1",
        internetMessageHeaders: [
          { name: "X-Priority", value: "5 (Lowest)" },
        ],
      }).importance
    ).toBe("low")

    const mapped = toNormalizedMessage(
      {
        uid: 9,
        flags: [],
        importance: "high",
        from: [],
        to: [],
        cc: [],
        bcc: [],
        date: 0,
        size: 0,
        attachments: [],
      },
      "INBOX"
    )
    expect(mapped.importance).toBe("high")
  })

  it("leaves importance undefined for normal or absent headers", () => {
    expect(
      mapGmailMessage({ id: "g-2", payload: { partId: "", mimeType: "text/plain", headers: [] } })
        .importance
    ).toBeUndefined()
    expect(
      mapGraphMessage({
        id: "graph-2",
        internetMessageHeaders: [{ name: "Importance", value: "normal" }],
      }).importance
    ).toBeUndefined()
  })
})
