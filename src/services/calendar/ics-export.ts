import { save as saveFileDialog } from "@tauri-apps/plugin-dialog"
import { writeTextFile } from "@tauri-apps/plugin-fs"

import type { CalendarEvent } from "./events"

/**
 * iCalendar (.ics) export for a single cached calendar event. The local
 * store keeps events in normalized epoch columns (not the original
 * VEVENT), so the export rebuilds a minimal RFC 5545 VEVENT: UTC stamps
 * for timed events, DATE values for all-day events (which are stored at
 * UTC midnight, end exclusive), escaped text fields, and the stored
 * recurrence lines (RRULE/EXDATE/RDATE) preserved.
 *
 * Other calendars (Outlook, Google, Apple) import the result, so the UID
 * is kept stable and the output folds at 75 octets per RFC 5545.
 */

export interface ExportIcsDeps {
  /** Destination picker; null = cancelled. Default: plugin-dialog save(). */
  save?: (suggestedFilename: string) => Promise<string | null>
  /** Write the text to the picked absolute path. Default: plugin-fs. */
  writeFile?: (absolutePath: string, contents: string) => Promise<void>
  /** Test seam: freeze DTSTAMP. */
  now?: Date
}

export type ExportIcsResult =
  | { status: "saved"; path: string }
  | { status: "cancelled" }

const CRLF = "\r\n"

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

/** RFC 5545 UTC DATE-TIME ("20260317T090000Z"). */
function formatUtcDateTime(seconds: number): string {
  const date = new Date(seconds * 1000)
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  )
}

/** RFC 5545 DATE ("20260319") from an epoch-second UTC instant. */
function formatUtcDate(seconds: number): string {
  const date = new Date(seconds * 1000)
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
}

/** RFC 5545 TEXT escaping: backslash, semicolon, comma, newline. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
}

/** Fold a content line at 75 octets (CRLF + single leading space on
 * continuation lines), never splitting a UTF-8 code point. */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder()
  if (encoder.encode(line).length <= 75) return line
  const chunks: string[] = []
  let current = ""
  let currentBytes = 0
  const limit = (): number => (chunks.length === 0 ? 75 : 74)
  for (const char of line) {
    const size = encoder.encode(char).length
    if (currentBytes + size > limit()) {
      chunks.push(current)
      current = ""
      currentBytes = 0
    }
    current += char
    currentBytes += size
  }
  if (current) chunks.push(current)
  return chunks.map((chunk, index) => (index === 0 ? chunk : ` ${chunk}`)).join(CRLF)
}

function icsStatus(status: string | null): string | null {
  switch ((status ?? "").toLowerCase()) {
    case "confirmed":
      return "CONFIRMED"
    case "tentative":
      return "TENTATIVE"
    case "cancelled":
      return "CANCELLED"
    default:
      return null
  }
}

function recurrenceLines(raw: string | null): string[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const result: string[] = []
  for (const value of parsed) {
    if (typeof value !== "string") continue
    const line = value.replace(/[\r\n]+/g, " ").trim()
    if (
      /^(RRULE|RDATE|EXDATE|EXRULE):/i.test(line) &&
      !result.includes(line)
    ) {
      result.push(line)
    }
  }
  return result
}

/** Build a complete VCALENDAR containing one VEVENT for the event. */
export function buildIcsForEvent(
  event: CalendarEvent,
  now: Date = new Date()
): string {
  const uid = (event.uid || `${event.id}@emailer.local`).replace(
    /[\r\n]+/g,
    " "
  )
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Emailer//Emailer//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${formatUtcDateTime(Math.floor(now.getTime() / 1000))}`,
  ]
  if (event.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${formatUtcDate(event.startAt)}`)
    lines.push(
      `DTEND;VALUE=DATE:${formatUtcDate(Math.max(event.endAt, event.startAt + 86400))}`
    )
  } else {
    lines.push(`DTSTART:${formatUtcDateTime(event.startAt)}`)
    lines.push(
      `DTEND:${formatUtcDateTime(Math.max(event.endAt, event.startAt + 1))}`
    )
  }
  if (event.summary) {
    lines.push(`SUMMARY:${escapeIcsText(event.summary)}`)
  }
  if (event.location) {
    lines.push(`LOCATION:${escapeIcsText(event.location)}`)
  }
  if (event.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`)
  }
  const status = icsStatus(event.status)
  if (status) lines.push(`STATUS:${status}`)
  if (typeof event.sequence === "number" && event.sequence > 0) {
    lines.push(`SEQUENCE:${event.sequence}`)
  }
  lines.push(...recurrenceLines(event.recurrence))
  lines.push("END:VEVENT", "END:VCALENDAR")
  return lines.map(foldIcsLine).join(CRLF) + CRLF
}

/** A filesystem-safe base name for the suggested .ics filename. */
export function icsFilenameFor(event: CalendarEvent): string {
  const raw = (event.summary ?? "event")
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
  const base = raw || "event"
  return base.toLowerCase().endsWith(".ics") ? base : `${base}.ics`
}

async function defaultSave(suggested: string): Promise<string | null> {
  return saveFileDialog({
    defaultPath: suggested,
    filters: [{ name: "iCalendar", extensions: ["ics"] }],
  })
}

/**
 * Ask the user where to save, then write the event's .ics file. Returns
 * {status:"cancelled"} when the save dialog is dismissed (no file, no
 * error); write failures propagate for the caller to surface.
 */
export async function exportEventToIcs(
  event: CalendarEvent,
  deps: ExportIcsDeps = {}
): Promise<ExportIcsResult> {
  const suggested = icsFilenameFor(event)
  const target = await (deps.save ?? defaultSave)(suggested)
  if (!target) return { status: "cancelled" }
  const ics = buildIcsForEvent(event, deps.now ?? new Date())
  const write =
    deps.writeFile ??
    ((absolutePath: string, contents: string) =>
      writeTextFile(absolutePath, contents))
  await write(target, ics)
  return { status: "saved", path: target }
}
