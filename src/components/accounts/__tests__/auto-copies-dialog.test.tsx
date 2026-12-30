import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"

import type { AccountInfo } from "@/stores/account-store"

const accountsHolder = vi.hoisted(() => ({
  setAccountAutoCopies: vi.fn(),
}))

vi.mock("@/services/db/accounts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/db/accounts")>()
  return {
    ...actual,
    setAccountAutoCopies: accountsHolder.setAccountAutoCopies,
  }
})

vi.mock("@/services/db/executor", () => ({
  getExecutor: vi.fn(() => ({})),
}))

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { useAccountStore } from "@/stores/account-store"
import { AutoCopiesDialog } from "../auto-copies-dialog"

const ACCOUNT: AccountInfo = {
  id: "acc-1",
  type: "gmail",
  email: "me@example.com",
  displayName: null,
  status: "active",
  unreadCount: 0,
  autoCc: [{ name: "Ada", email: "ada@example.com" }],
  autoBcc: [{ email: "archive@example.com" }],
}

beforeEach(() => {
  accountsHolder.setAccountAutoCopies.mockReset()
  accountsHolder.setAccountAutoCopies.mockResolvedValue(undefined)
  vi.spyOn(useAccountStore.getState(), "reload").mockResolvedValue()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("AutoCopiesDialog", () => {
  it("prefills stored addresses and saves parsed lists", async () => {
    const onOpenChange = vi.fn()
    render(
      <AutoCopiesDialog account={ACCOUNT} open onOpenChange={onOpenChange} />
    )
    expect(
      screen.getByLabelText<HTMLInputElement>("Automatic Cc").value
    ).toBe("Ada <ada@example.com>")
    expect(
      screen.getByLabelText<HTMLInputElement>("Automatic Bcc").value
    ).toBe("archive@example.com")

    fireEvent.change(screen.getByLabelText("Automatic Cc"), {
      target: { value: "Ada <ada@example.com>, bob@example.org" },
    })
    fireEvent.change(screen.getByLabelText("Automatic Bcc"), {
      target: { value: "" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() => {
      expect(accountsHolder.setAccountAutoCopies).toHaveBeenCalledWith(
        expect.anything(),
        "acc-1",
        {
          cc: [
            { name: "Ada", email: "ada@example.com" },
            { email: "bob@example.org" },
          ],
          bcc: [],
        }
      )
    })
    expect(useAccountStore.getState().reload).toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("shows a validation error for an invalid address without saving", async () => {
    render(<AutoCopiesDialog account={ACCOUNT} open onOpenChange={vi.fn()} />)
    fireEvent.change(screen.getByLabelText("Automatic Cc"), {
      target: { value: "not-an-address" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("not-an-address")
    })
    expect(accountsHolder.setAccountAutoCopies).not.toHaveBeenCalled()
  })
})
