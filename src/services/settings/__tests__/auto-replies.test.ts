import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { insertAccount } from "../../db/accounts"
import { createTestExecutor, type TestExecutor } from "../../db/__tests__/test-executor"
import { GmailApiError } from "../../email/gmail-api"
import { GraphApiError } from "../../email/graph-api"
import type { AutoReplySettings, EmailProvider } from "../../email/types"
import {
  AutoReplyPermissionError,
  AutoReplyUnsupportedError,
  AutoReplyValidationError,
  loadAutoReplySettings,
  saveAutoReplySettings,
  validateAutoReplySettings,
} from "../auto-replies"

const SETTINGS: AutoReplySettings = {
  enabled: true,
  subject: "Away",
  body: "Back Monday.",
  startsAt: 1_800_000_000,
  endsAt: 1_800_360_000,
  audience: "contacts",
}

function fakeProvider(overrides: Partial<EmailProvider> = {}): EmailProvider {
  return {
    getAutoReplySettings: vi.fn(async () => SETTINGS),
    setAutoReplySettings: vi.fn(async () => {}),
    ...overrides,
  } as unknown as EmailProvider
}

describe("validateAutoReplySettings", () => {
  it("accepts a complete schedule and floors fractional seconds", () => {
    expect(
      validateAutoReplySettings({
        ...SETTINGS,
        startsAt: 1_800_000_000.9,
        endsAt: 1_800_360_000.2,
      })
    ).toEqual({
      ...SETTINGS,
      startsAt: 1_800_000_000,
      endsAt: 1_800_360_000,
    })
  })

  it("allows disabled empty replies and no schedule", () => {
    const settings = validateAutoReplySettings({
      enabled: false,
      subject: "",
      body: "",
      startsAt: null,
      endsAt: null,
      audience: "everyone",
    })
    expect(settings.enabled).toBe(false)
  })

  it("rejects a one-sided schedule", () => {
    expect(() =>
      validateAutoReplySettings({ ...SETTINGS, endsAt: null })
    ).toThrow(AutoReplyValidationError)
    expect(() =>
      validateAutoReplySettings({ ...SETTINGS, startsAt: null })
    ).toThrow(/both a start and an end/)
  })

  it("rejects an end time at or before the start", () => {
    expect(() =>
      validateAutoReplySettings({
        ...SETTINGS,
        endsAt: SETTINGS.startsAt as number,
      })
    ).toThrow(/after the start/)
  })

  it("requires a message when enabled", () => {
    expect(() =>
      validateAutoReplySettings({ ...SETTINGS, body: "   " })
    ).toThrow(/reply message/)
  })
})

describe("auto-reply service", () => {
  let executor: TestExecutor

  beforeEach(() => {
    executor = createTestExecutor()
  })

  afterEach(() => {
    executor.close()
  })

  it("loads settings through the account's provider", async () => {
    const row = await insertAccount(executor, {
      type: "gmail",
      email: "me@gmail.com",
    })
    const provider = fakeProvider()

    const loaded = await loadAutoReplySettings(executor, row.id, { provider })

    expect(loaded).toEqual({ settings: SETTINGS, provider: "gmail" })
    expect(provider.getAutoReplySettings).toHaveBeenCalledTimes(1)
  })

  it("reports IMAP accounts as unsupported", async () => {
    const row = await insertAccount(executor, {
      type: "imap",
      email: "me@example.com",
    })
    await expect(
      loadAutoReplySettings(executor, row.id, { provider: fakeProvider() })
    ).rejects.toBeInstanceOf(AutoReplyUnsupportedError)
  })

  it("throws for a missing account", async () => {
    await expect(
      loadAutoReplySettings(executor, "nope", { provider: fakeProvider() })
    ).rejects.toThrow(/not found/)
  })

  it("saves validated settings through the provider", async () => {
    const row = await insertAccount(executor, {
      type: "microsoft",
      email: "me@outlook.com",
    })
    const provider = fakeProvider()

    await saveAutoReplySettings(executor, row.id, SETTINGS, { provider })

    expect(provider.setAutoReplySettings).toHaveBeenCalledWith(SETTINGS)
  })

  it("does not call the provider when validation fails", async () => {
    const row = await insertAccount(executor, {
      type: "gmail",
      email: "me@gmail.com",
    })
    const provider = fakeProvider()

    await expect(
      saveAutoReplySettings(
        executor,
        row.id,
        { ...SETTINGS, body: "" },
        { provider }
      )
    ).rejects.toBeInstanceOf(AutoReplyValidationError)
    expect(provider.setAutoReplySettings).not.toHaveBeenCalled()
  })

  it("maps Microsoft Graph 403 to a re-authenticate permission error", async () => {
    const row = await insertAccount(executor, {
      type: "microsoft",
      email: "me@outlook.com",
    })
    const provider = fakeProvider({
      getAutoReplySettings: vi.fn(async () => {
        throw new GraphApiError(403, "Graph GET failed with 403", "ErrorAccessDenied")
      }),
    })

    const error = await loadAutoReplySettings(executor, row.id, {
      provider,
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AutoReplyPermissionError)
    expect((error as Error).message).toMatch(/Re-authenticate/)
  })

  it("maps Gmail 403 to a permission error", async () => {
    const row = await insertAccount(executor, {
      type: "gmail",
      email: "me@gmail.com",
    })
    const provider = fakeProvider({
      setAutoReplySettings: vi.fn(async () => {
        throw new GmailApiError(403, "Gmail PUT failed with 403", "forbidden")
      }),
    })

    await expect(
      saveAutoReplySettings(executor, row.id, SETTINGS, { provider })
    ).rejects.toBeInstanceOf(AutoReplyPermissionError)
  })
})
