import { afterEach, describe, expect, it } from "vitest"

import { useAccountStore } from "@/stores/account-store"
import { getComposerPayload, useComposerStore } from "@/stores/composer-store"
import {
  applyAutoCopiesToComposer,
  AutoCopiesValidationError,
  formatAddressListInput,
  parseAddressListInput,
} from "../auto-copies"

afterEach(() => {
  useAccountStore.setState({ accounts: [], activeAccountId: null })
  useComposerStore.getState().reset()
})

describe("parseAddressListInput", () => {
  it("parses bare, named, quoted, comma/semicolon and newline-separated addresses", () => {
    const parsed = parseAddressListInput(
      'a@example.com, Ada <ada@example.com>; "Doe, Jane" <jane@example.org>\n"Quote \\"Q\\"" <q@example.net>'
    )
    expect(parsed).toEqual([
      { email: "a@example.com" },
      { name: "Ada", email: "ada@example.com" },
      { name: "Doe, Jane", email: "jane@example.org" },
      { name: 'Quote "Q"', email: "q@example.net" },
    ])
  })

  it("dedupes case-insensitively and ignores empty entries", () => {
    expect(
      parseAddressListInput("a@example.com, , A@EXAMPLE.COM; ada <a@example.com>")
    ).toEqual([{ email: "a@example.com" }])
  })

  it("throws a validation error naming the bad entry", () => {
    expect(() =>
      parseAddressListInput("ok@example.com, not-an-address")
    ).toThrow(AutoCopiesValidationError)
    expect(() => parseAddressListInput("not-an-address")).toThrow(
      /not-an-address/
    )
  })

  it("formats stored addresses back into editable text and round-trips", () => {
    const addresses = [
      { email: "a@example.com" },
      { name: "Doe, Jane", email: "jane@example.org" },
      { name: "Ada", email: "ada@example.com" },
    ]
    const text = formatAddressListInput(addresses)
    expect(text).toBe(
      'a@example.com, "Doe, Jane" <jane@example.org>, Ada <ada@example.com>'
    )
    expect(parseAddressListInput(text)).toEqual(addresses)
  })
})

describe("applyAutoCopiesToComposer", () => {
  it("merges account defaults into Cc/Bcc, dedupes and reveals the rows", () => {
    useAccountStore.setState({
      accounts: [
        {
          id: "acc-1",
          type: "gmail",
          email: "me@example.com",
          displayName: null,
          status: "active",
          unreadCount: 0,
          autoCc: [
            { name: "Ada", email: "ada@example.com" },
            { email: "to@example.com" },
          ],
          autoBcc: [
            { email: "archive@example.com" },
            { email: "ada@example.com" },
          ],
        },
      ],
      activeAccountId: "acc-1",
    })
    useComposerStore.getState().openNew("acc-1")
    useComposerStore.getState().setTo([{ email: "to@example.com" }])

    applyAutoCopiesToComposer("acc-1")

    const state = useComposerStore.getState()
    expect(state.cc).toEqual([{ name: "Ada", email: "ada@example.com" }])
    expect(state.bcc).toEqual([{ email: "archive@example.com" }])
    expect(state.showCc).toBe(true)
    expect(state.showBcc).toBe(true)
    expect(getComposerPayload().cc).toEqual(state.cc)

    // A second application (e.g. re-open path) never duplicates.
    applyAutoCopiesToComposer("acc-1")
    expect(useComposerStore.getState().cc).toHaveLength(1)
    expect(useComposerStore.getState().bcc).toHaveLength(1)
  })

  it("is a no-op without auto copies or an unknown account", () => {
    useAccountStore.setState({
      accounts: [
        {
          id: "acc-1",
          type: "imap",
          email: "me@example.com",
          displayName: null,
          status: "active",
          unreadCount: 0,
        },
      ],
      activeAccountId: "acc-1",
    })
    useComposerStore.getState().openNew("acc-1")
    applyAutoCopiesToComposer("acc-1")
    applyAutoCopiesToComposer("missing")
    applyAutoCopiesToComposer(null)
    expect(useComposerStore.getState().cc).toEqual([])
    expect(useComposerStore.getState().bcc).toEqual([])
    expect(useComposerStore.getState().showCc).toBe(false)
    expect(useComposerStore.getState().showBcc).toBe(false)
  })
})
