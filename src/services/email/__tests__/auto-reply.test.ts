import { beforeEach, describe, expect, it } from "vitest"

import {
  autoReplyToGmailVacation,
  createGmailProvider,
  gmailVacationToAutoReply,
} from "../gmail-provider"
import {
  createMicrosoftGraphProvider,
  graphAutoReplyToSettings,
  parseGraphDateTime,
  settingsToGraphAutoReply,
} from "../microsoft-graph-provider"
import { clearGmailTokenCache } from "../token-manager"
import type { AutoReplySettings } from "../types"
import {
  createFetchMock,
  gmailAccount,
  mockTokenSuccess,
} from "./gmail-fixtures"
import {
  microsoftAccount,
  microsoftEnvelope,
  mockEntraTokenSuccess,
} from "./microsoft-fixtures"

beforeEach(() => {
  clearGmailTokenCache()
})

describe("Gmail auto-reply mapping", () => {
  const fullSettings: AutoReplySettings = {
    enabled: true,
    subject: "Out of office",
    body: "Back on Monday.",
    startsAt: 1_800_000_000,
    endsAt: 1_800_360_000,
    audience: "contacts",
  }

  it("maps a Gmail vacation response into provider-agnostic settings", () => {
    const settings = gmailVacationToAutoReply({
      enableAutoReply: true,
      responseSubject: "Away",
      responseBodyPlainText: "I'm away.",
      restrictToDomain: true,
      startTime: "1800000000000",
      endTime: "1800360000000",
    })
    expect(settings).toEqual({
      enabled: true,
      subject: "Away",
      body: "I'm away.",
      startsAt: 1_800_000_000,
      endsAt: 1_800_360_000,
      audience: "organization",
    })
  })

  it("defaults missing Gmail fields to disabled, no schedule, everyone", () => {
    expect(gmailVacationToAutoReply({})).toEqual({
      enabled: false,
      subject: "",
      body: "",
      startsAt: null,
      endsAt: null,
      audience: "everyone",
    })
  })

  it("writes the Gmail PUT shape with UTC millisecond schedule strings", () => {
    expect(autoReplyToGmailVacation(fullSettings)).toEqual({
      enableAutoReply: true,
      responseSubject: "Out of office",
      responseBodyPlainText: "Back on Monday.",
      restrictToContacts: true,
      restrictToDomain: false,
      startTime: "1800000000000",
      endTime: "1800360000000",
    })
  })

  it("omits schedule times when neither bound is set", () => {
    const vacation = autoReplyToGmailVacation({
      ...fullSettings,
      startsAt: null,
      endsAt: null,
    })
    expect(vacation.startTime).toBeUndefined()
    expect(vacation.endTime).toBeUndefined()
  })

  it("round-trips through the Gmail provider endpoints", async () => {
    const mock = createFetchMock()
    mockTokenSuccess(mock)
    mock.on("GET", "/settings/vacation", () => ({
      json: {
        enableAutoReply: true,
        responseSubject: "Away",
        responseBodyPlainText: "See you soon",
        restrictToContacts: true,
        startTime: "1800000000000",
        endTime: "1800360000000",
      },
    }))
    mock.on("PUT", "/settings/vacation", () => ({
      json: {
        enableAutoReply: true,
        responseSubject: "Away",
        responseBodyPlainText: "See you soon",
      },
    }))
    const provider = createGmailProvider(
      gmailAccount(),
      { password: "" },
      { tokenEnvelope: { refreshToken: "rt-1" }, fetchImpl: mock.fetch }
    )

    const loaded = await provider.getAutoReplySettings?.()
    expect(loaded).toMatchObject({
      enabled: true,
      subject: "Away",
      body: "See you soon",
      audience: "contacts",
      startsAt: 1_800_000_000,
    })

    await provider.setAutoReplySettings?.(fullSettings)
    const put = mock.callsTo("/settings/vacation").find((c) => c.method === "PUT")
    expect(put).toBeDefined()
    expect(JSON.parse(put?.body ?? "{}")).toEqual(
      autoReplyToGmailVacation(fullSettings)
    )
  })
})

describe("Microsoft Graph auto-reply mapping", () => {
  it("parses UTC and IANA dateTimeTimeZone values", () => {
    expect(
      parseGraphDateTime({
        dateTime: "2026-07-01T10:00:00.0000000",
        timeZone: "UTC",
      })
    ).toBe(Date.UTC(2026, 6, 1, 10, 0, 0) / 1000)
    // Europe/Oslo is UTC+2 in summer.
    expect(
      parseGraphDateTime({
        dateTime: "2026-07-01T10:00:00.0000000",
        timeZone: "Europe/Oslo",
      })
    ).toBe(Date.UTC(2026, 6, 1, 8, 0, 0) / 1000)
    // Unknown Windows zone names fall back to wall time treated as UTC.
    expect(
      parseGraphDateTime({
        dateTime: "2026-07-01T10:00:00.0000000",
        timeZone: "W. Europe Standard Time",
      })
    ).toBe(Date.UTC(2026, 6, 1, 10, 0, 0) / 1000)
    expect(parseGraphDateTime(null)).toBeNull()
  })

  it("maps Graph HTML auto-replies to plain text and normalizes enums", () => {
    const settings = graphAutoReplyToSettings({
      status: "Scheduled",
      externalAudience: "ContactsOnly",
      externalReplyMessage:
        "<html><body><p>Hi there,<br>I'm away &amp; back Monday.</p></body></html>",
      internalReplyMessage: "<p>internal</p>",
      scheduledStartDateTime: {
        dateTime: "2026-07-01T10:00:00.0000000",
        timeZone: "UTC",
      },
      scheduledEndDateTime: {
        dateTime: "2026-07-05T10:00:00.0000000",
        timeZone: "UTC",
      },
    })
    expect(settings).toEqual({
      enabled: true,
      subject: "",
      body: "Hi there,\nI'm away & back Monday.",
      startsAt: Date.UTC(2026, 6, 1, 10, 0, 0) / 1000,
      endsAt: Date.UTC(2026, 6, 5, 10, 0, 0) / 1000,
      audience: "contacts",
    })
  })

  it("maps organization and disabled Graph states", () => {
    expect(
      graphAutoReplyToSettings({
        status: "disabled",
        externalAudience: "none",
        internalReplyMessage: "Away",
      })
    ).toEqual({
      enabled: false,
      subject: "",
      body: "Away",
      startsAt: null,
      endsAt: null,
      audience: "organization",
    })
  })

  it("builds the Graph PATCH value with scheduled UTC times and HTML body", () => {
    const value = settingsToGraphAutoReply({
      enabled: true,
      subject: "ignored",
      body: "Away <today> & tomorrow\nSee you soon",
      startsAt: Date.UTC(2026, 6, 1, 10, 0, 0) / 1000,
      endsAt: Date.UTC(2026, 6, 5, 10, 0, 0) / 1000,
      audience: "organization",
    })
    expect(value).toEqual({
      status: "scheduled",
      externalAudience: "none",
      internalReplyMessage:
        "<html><body><p>Away &lt;today&gt; &amp; tomorrow<br>See you soon</p></body></html>",
      externalReplyMessage:
        "<html><body><p>Away &lt;today&gt; &amp; tomorrow<br>See you soon</p></body></html>",
      scheduledStartDateTime: {
        dateTime: "2026-07-01T10:00:00.0000000",
        timeZone: "UTC",
      },
      scheduledEndDateTime: {
        dateTime: "2026-07-05T10:00:00.0000000",
        timeZone: "UTC",
      },
    })
  })

  it("uses alwaysEnabled without a schedule and disabled when off", () => {
    expect(
      settingsToGraphAutoReply({
        enabled: true,
        subject: "",
        body: "Away",
        startsAt: null,
        endsAt: null,
        audience: "contacts",
      })
    ).toMatchObject({
      status: "alwaysEnabled",
      externalAudience: "contactsOnly",
    })
    expect(
      settingsToGraphAutoReply({
        enabled: false,
        subject: "",
        body: "Away",
        startsAt: null,
        endsAt: null,
        audience: "everyone",
      })
    ).toMatchObject({ status: "disabled", externalAudience: "all" })
  })

  it("round-trips through the Graph provider endpoints", async () => {
    const mock = createFetchMock()
    mockEntraTokenSuccess(mock)
    mock.on("GET", "/me/mailboxSettings", () => ({
      json: {
        automaticRepliesSetting: {
          status: "alwaysEnabled",
          externalAudience: "all",
          externalReplyMessage:
            "<html><body><p>I am away.</p></body></html>",
          internalReplyMessage: "<html><body><p>I am away.</p></body></html>",
        },
      },
    }))
    mock.on("PATCH", "/me/mailboxSettings", () => ({
      json: { automaticRepliesSetting: { status: "scheduled" } },
    }))
    const provider = createMicrosoftGraphProvider(
      microsoftAccount(),
      { password: "" },
      { tokenEnvelope: microsoftEnvelope, fetchImpl: mock.fetch }
    )

    const loaded = await provider.getAutoReplySettings?.()
    expect(loaded).toEqual({
      enabled: true,
      subject: "",
      body: "I am away.",
      startsAt: null,
      endsAt: null,
      audience: "everyone",
    })

    const next: AutoReplySettings = {
      enabled: true,
      subject: "",
      body: "Back Monday.",
      startsAt: 1_800_000_000,
      endsAt: 1_800_360_000,
      audience: "everyone",
    }
    await provider.setAutoReplySettings?.(next)
    const patch = mock.callsTo("/me/mailboxSettings").find(
      (c) => c.method === "PATCH"
    )
    expect(patch).toBeDefined()
    expect(JSON.parse(patch?.body ?? "{}")).toEqual({
      automaticRepliesSetting: settingsToGraphAutoReply(next),
    })
  })
})
