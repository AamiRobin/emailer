import { describe, expect, it, vi } from "vitest"

import type { CalendarEvent } from "../events"
import {
  buildIcsForEvent,
  escapeIcsText,
  exportEventToIcs,
  foldIcsLine,
  icsFilenameFor,
} from "../ics-export"

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: "evt-1",
    sourceId: "src-1",
    calendarId: "cal-1",
    uid: "abc-123@example.com",
    summary: "Design review",
    location: "Room 4; HQ",
    description: "Line one\nLine two, with comma",
    startAt: Date.UTC(2026, 2, 17, 9, 0, 0) / 1000,
    endAt: Date.UTC(2026, 2, 17, 10, 30, 0) / 1000,
    allDay: false,
    recurrence: null,
    status: "confirmed",
    ...overrides,
  }
}

describe("buildIcsForEvent", () => {
  it("builds a VCALENDAR with a UTC VEVENT, escaped text fields and status", () => {
    const ics = buildIcsForEvent(
      event(),
      new Date("2026-03-01T12:00:00Z")
    )
    expect(ics).toContain("BEGIN:VCALENDAR\r\n")
    expect(ics).toContain("VERSION:2.0\r\n")
    expect(ics).toContain(
      "PRODID:-//Emailer//Emailer//EN\r\n"
    )
    expect(ics).toContain("UID:abc-123@example.com\r\n")
    expect(ics).toContain("DTSTAMP:20260301T120000Z\r\n")
    expect(ics).toContain("DTSTART:20260317T090000Z\r\n")
    expect(ics).toContain("DTEND:20260317T103000Z\r\n")
    expect(ics).toContain("SUMMARY:Design review\r\n")
    expect(ics).toContain("LOCATION:Room 4\\; HQ\r\n")
    expect(ics).toContain("DESCRIPTION:Line one\\nLine two\\, with comma\r\n")
    expect(ics).toContain("STATUS:CONFIRMED\r\n")
    expect(ics).toContain("END:VEVENT\r\nEND:VCALENDAR\r\n")
    // CRLF only — no bare LF anywhere.
    expect(ics.replace(/\r\n/g, "")).not.toContain("\n")
  })

  it("emits all-day events as VALUE=DATE with an exclusive end", () => {
    const ics = buildIcsForEvent(
      event({
        allDay: true,
        startAt: Date.UTC(2026, 2, 19) / 1000,
        endAt: Date.UTC(2026, 2, 21) / 1000,
      })
    )
    expect(ics).toContain("DTSTART;VALUE=DATE:20260319\r\n")
    expect(ics).toContain("DTEND;VALUE=DATE:20260321\r\n")
    expect(ics).not.toContain("DTSTART:2026")
  })

  it("preserves recurrence rules and maps tentative/cancelled statuses", () => {
    const ics = buildIcsForEvent(
      event({
        summary: null,
        location: null,
        description: null,
        status: "tentative",
        sequence: 3,
        recurrence: JSON.stringify([
          "RRULE:FREQ=WEEKLY;BYDAY=TU",
          "EXDATE:20260324T090000Z",
          "not-a-rule",
        ]),
      })
    )
    expect(ics).toContain("STATUS:TENTATIVE\r\n")
    expect(ics).toContain("SEQUENCE:3\r\n")
    expect(ics).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU\r\n")
    expect(ics).toContain("EXDATE:20260324T090000Z\r\n")
    expect(ics).not.toContain("not-a-rule")
    expect(ics).not.toContain("SUMMARY:")
    expect(
      buildIcsForEvent(event({ status: "cancelled" }))
    ).toContain("STATUS:CANCELLED\r\n")
  })

  it("folds long UTF-8 lines at 75 octets without splitting code points", () => {
    const long = "Résumé ".repeat(30) + "end"
    const line = `SUMMARY:${escapeIcsText(long)}`
    const folded = foldIcsLine(line)
    for (const part of folded.split("\r\n")) {
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75)
    }
    expect(folded.replace(/\r\n /g, "")).toBe(line)
    const ics = buildIcsForEvent(event({ summary: long }))
    // Unfold and confirm the summary survived intact.
    expect(ics.replace(/\r\n /g, "")).toContain(`SUMMARY:${long}`)
  })
})

describe("icsFilenameFor and exportEventToIcs", () => {
  it("sanitizes path-unsafe characters and appends .ics", () => {
    expect(
      icsFilenameFor(event({ summary: "Design: review / Q3?" }))
    ).toBe("Design review Q3.ics")
    expect(icsFilenameFor(event({ summary: null }))).toBe("event.ics")
    expect(icsFilenameFor(event({ summary: "notes.ics" }))).toBe("notes.ics")
  })

  it("asks for a destination, writes the ICS and reports saved", async () => {
    const save = vi.fn(async (suggested: string) => {
      expect(suggested).toBe("Design review.ics")
      return "/tmp/design.ics"
    })
    const writeFile = vi.fn(async (path: string, contents: string) => {
      void path
      void contents
    })
    const result = await exportEventToIcs(event(), {
      save,
      writeFile,
      now: new Date("2026-03-01T12:00:00Z"),
    })
    expect(result).toEqual({ status: "saved", path: "/tmp/design.ics" })
    expect(writeFile).toHaveBeenCalledWith(
      "/tmp/design.ics",
      expect.stringContaining("SUMMARY:Design review")
    )
  })

  it("returns cancelled without writing when the dialog is dismissed", async () => {
    const writeFile = vi.fn(async () => {})
    const result = await exportEventToIcs(event(), {
      save: async () => null,
      writeFile,
    })
    expect(result).toEqual({ status: "cancelled" })
    expect(writeFile).not.toHaveBeenCalled()
  })
})
