import { describe, expect, it, vi } from "vitest"

import { pickIcsFile } from "../ics-import"

describe("pickIcsFile", () => {
  it("reads the picked .ics file text", async () => {
    const open = vi.fn(async () => "/tmp/invite.ics")
    const readTextFile = vi.fn(async (path: string) => {
      expect(path).toBe("/tmp/invite.ics")
      return "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"
    })

    const text = await pickIcsFile({ open, readTextFile })

    expect(open).toHaveBeenCalledTimes(1)
    expect(text).toBe("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n")
  })

  it("returns null without reading when the picker is dismissed", async () => {
    const readTextFile = vi.fn(async () => "unused")
    const text = await pickIcsFile({ open: async () => null, readTextFile })
    expect(text).toBeNull()
    expect(readTextFile).not.toHaveBeenCalled()
  })
})
