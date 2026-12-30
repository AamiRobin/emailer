import { afterEach, describe, expect, it } from "vitest"

import {
  createTestExecutor,
  type TestExecutor,
} from "../../db/__tests__/test-executor"
import {
  getAccount,
  insertAccount,
  parseAccountAddressList,
  setAccountAutoCopies,
  toEmailAccount,
} from "../accounts"
import {
  setAccountStoreExecutor,
  useAccountStore,
} from "@/stores/account-store"

let executor: TestExecutor | null = null

function freshExecutor(): TestExecutor {
  executor = createTestExecutor()
  return executor
}

afterEach(() => {
  setAccountStoreExecutor(null)
  useAccountStore.setState({ accounts: [], activeAccountId: null, loaded: false })
  executor?.close()
  executor = null
})

describe("account automatic Cc/Bcc persistence", () => {
  it("round-trips through setAccountAutoCopies, the row mapper and the account store", async () => {
    const db = freshExecutor()
    const row = await insertAccount(db, {
      type: "imap",
      email: "me@example.com",
    })
    expect(toEmailAccount(row).autoCc).toBeUndefined()

    await setAccountAutoCopies(db, row.id, {
      cc: [{ name: "Ada", email: "ada@example.com" }],
      bcc: [{ email: "archive@example.com" }],
    })
    const stored = await getAccount(db, row.id)
    expect(JSON.parse(stored?.auto_cc_json ?? "null")).toEqual([
      { name: "Ada", email: "ada@example.com" },
    ])
    expect(JSON.parse(stored?.auto_bcc_json ?? "null")).toEqual([
      { email: "archive@example.com" },
    ])
    const emailAccount = toEmailAccount(stored!)
    expect(emailAccount.autoCc).toEqual([
      { name: "Ada", email: "ada@example.com" },
    ])
    expect(emailAccount.autoBcc).toEqual([{ email: "archive@example.com" }])

    setAccountStoreExecutor(db)
    await useAccountStore.getState().reload()
    const info = useAccountStore
      .getState()
      .accounts.find((account) => account.id === row.id)
    expect(info?.autoCc).toEqual([{ name: "Ada", email: "ada@example.com" }])
    expect(info?.autoBcc).toEqual([{ email: "archive@example.com" }])

    await setAccountAutoCopies(db, row.id, { cc: [], bcc: [] })
    const cleared = await getAccount(db, row.id)
    expect(cleared?.auto_cc_json).toBeNull()
    expect(cleared?.auto_bcc_json).toBeNull()
    expect(toEmailAccount(cleared!).autoCc).toBeUndefined()
  })

  it("degrades corrupt stored JSON to an empty list", () => {
    expect(parseAccountAddressList("{not json")).toEqual([])
    expect(parseAccountAddressList(JSON.stringify({ email: "x@y.z" }))).toEqual(
      []
    )
    expect(
      parseAccountAddressList(
        JSON.stringify([{ email: "  " }, { name: 1, email: "a@b.co" }, null])
      )
    ).toEqual([{ email: "a@b.co" }])
  })
})
