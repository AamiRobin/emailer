import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"

import type { AccountInfo } from "@/stores/account-store"
import type { AutoReplySettings } from "@/services/email/types"

const serviceHolder = vi.hoisted(() => ({
  loadAutoReplySettingsFor: vi.fn(),
  saveAutoReplySettingsFor: vi.fn(),
}))

vi.mock("@/services/settings/auto-replies", () => serviceHolder)

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import {
  localInputToUnix,
  unixToLocalInput,
} from "../auto-reply-datetime"
import { AutoReplyDialog } from "../auto-reply-dialog"

const GMAIL_SETTINGS: AutoReplySettings = {
  enabled: true,
  subject: "Out of office",
  body: "Back on Monday.",
  startsAt: null,
  endsAt: null,
  audience: "everyone",
}

function account(
  type: "gmail" | "microsoft" | "imap",
  overrides: Partial<AccountInfo> = {}
): AccountInfo {
  return {
    id: "acc-1",
    type,
    email: "me@example.com",
    displayName: null,
    status: "active",
    unreadCount: 0,
    ...overrides,
  }
}

function renderDialog(
  target: AccountInfo | null,
  onOpenChange = vi.fn()
): ReturnType<typeof render> {
  return render(
    <AutoReplyDialog
      account={target}
      open={target !== null}
      onOpenChange={onOpenChange}
    />
  )
}

function chooseOption(option: HTMLElement): void {
  fireEvent.pointerDown(option)
  fireEvent.click(option)
}

beforeEach(() => {
  serviceHolder.loadAutoReplySettingsFor.mockReset()
  serviceHolder.saveAutoReplySettingsFor.mockReset()
  serviceHolder.loadAutoReplySettingsFor.mockResolvedValue({
    settings: GMAIL_SETTINGS,
    provider: "gmail",
  })
  serviceHolder.saveAutoReplySettingsFor.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("datetime-local conversion", () => {
  it("round-trips local wall-clock values", () => {
    const value = "2026-07-01T10:30"
    const seconds = localInputToUnix(value)
    expect(seconds).not.toBeNull()
    expect(unixToLocalInput(seconds)).toBe(value)
    expect(localInputToUnix("")).toBeNull()
    expect(unixToLocalInput(null)).toBe("")
  })
})

describe("AutoReplyDialog", () => {
  it("loads and renders the provider's current settings", async () => {
    renderDialog(account("gmail"))

    await waitFor(() => {
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("Message").value
      ).toBe("Back on Monday.")
    })
    expect(
      screen.getByLabelText<HTMLInputElement>("Subject").value
    ).toBe("Out of office")
    expect(
      screen.getByRole("switch", { name: "Automatic replies on" })
        .getAttribute("aria-checked")
    ).toBe("true")
    expect(serviceHolder.loadAutoReplySettingsFor).toHaveBeenCalledWith("acc-1")
  })

  it("saves the edited settings with the schedule converted to unix seconds", async () => {
    const onOpenChange = vi.fn()
    renderDialog(account("gmail"), onOpenChange)
    await waitFor(() => {
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("Message").value
      ).toBe("Back on Monday.")
    })

    fireEvent.change(screen.getByLabelText("Subject"), {
      target: { value: "Vacation" },
    })
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "See you next week." },
    })
    fireEvent.click(screen.getByRole("switch", { name: "Automatic replies on" }))
    fireEvent.click(
      screen.getByRole("combobox", {
        name: "Who receives automatic replies",
      })
    )
    const listbox = (await screen.findAllByRole("listbox")).at(-1)
    if (!listbox) throw new Error("select listbox did not open")
    chooseOption(
      within(listbox).getByRole("option", { name: "Contacts only" })
    )
    fireEvent.change(screen.getByLabelText("Start"), {
      target: { value: "2026-07-01T10:00" },
    })
    fireEvent.change(screen.getByLabelText("End"), {
      target: { value: "2026-07-05T10:00" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }))

    await waitFor(() => {
      expect(serviceHolder.saveAutoReplySettingsFor).toHaveBeenCalledWith(
        "acc-1",
        {
          enabled: false,
          subject: "Vacation",
          body: "See you next week.",
          startsAt: localInputToUnix("2026-07-01T10:00"),
          endsAt: localInputToUnix("2026-07-05T10:00"),
          audience: "contacts",
        }
      )
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("rejects a half-filled schedule client-side", async () => {
    renderDialog(account("gmail"))
    await waitFor(() => {
      expect(screen.getByLabelText("Start")).toBeTruthy()
    })

    fireEvent.change(screen.getByLabelText("Start"), {
      target: { value: "2026-07-01T10:00" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }))

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(
        /both a start and an end/
      )
    })
    expect(serviceHolder.saveAutoReplySettingsFor).not.toHaveBeenCalled()
  })

  it("keeps the dialog open and shows a provider error", async () => {
    serviceHolder.saveAutoReplySettingsFor.mockRejectedValue(
      new Error("Microsoft did not allow automatic replies.")
    )
    const onOpenChange = vi.fn()
    renderDialog(account("gmail"), onOpenChange)
    await waitFor(() => {
      expect(screen.getByLabelText("Subject")).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }))

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Microsoft did not allow automatic replies."
      )
    })
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it("hides the subject for Microsoft accounts and sends an empty subject", async () => {
    serviceHolder.loadAutoReplySettingsFor.mockResolvedValue({
      settings: { ...GMAIL_SETTINGS, subject: "", audience: "organization" },
      provider: "microsoft",
    })
    renderDialog(account("microsoft"))
    await waitFor(() => {
      expect(
        screen.getByLabelText<HTMLTextAreaElement>("Message").value
      ).toBe("Back on Monday.")
    })

    expect(screen.queryByLabelText("Subject")).toBeNull()
    expect(
      screen.getByRole("combobox", {
        name: "Who receives automatic replies",
      }).textContent
    ).toContain("No one outside my organization")
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }))

    await waitFor(() => {
      expect(serviceHolder.saveAutoReplySettingsFor).toHaveBeenCalledWith(
        "acc-1",
        expect.objectContaining({ subject: "", audience: "organization" })
      )
    })
  })

  it("shows the load error with a close action", async () => {
    serviceHolder.loadAutoReplySettingsFor.mockRejectedValue(
      new Error("Re-authenticate the account")
    )
    const onOpenChange = vi.fn()
    renderDialog(account("microsoft"), onOpenChange)

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Re-authenticate the account"
      )
    })
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
