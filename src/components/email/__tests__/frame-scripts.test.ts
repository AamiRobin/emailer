import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import path from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  EMAILER_FIND_ACTIVE_ATTR,
  EMAILER_FIND_COMMAND_TYPE,
  EMAILER_FIND_ESCAPE_TYPE,
  EMAILER_FIND_MARK_ATTR,
  EMAILER_FIND_OPEN_TYPE,
  EMAILER_FIND_STATE_TYPE,
  MAX_FIND_MATCHES,
} from "../find-session"
import { FIND_SCRIPT, LINK_SCRIPT, RESIZE_SCRIPT } from "../frame-scripts"
import {
  EMAILER_LINK_MESSAGE_TYPE,
  EMAILER_RESIZE_MESSAGE_TYPE,
} from "../safe-email-frame"

/**
 * Frame-script contract tests (parity round 4):
 * - the Tauri CSP's pinned SHA-256 hashes must match the exact raw script
 *   strings inlined into email frames (a mismatch would silently block
 *   resize/find/link behavior in packaged builds);
 * - the hardcoded protocol literals in the raw scripts must match the
 *   exported constants the shell validates against;
 * - the raw scripts execute correctly in a jsdom frame.
 */

afterEach(() => {
  document.body.innerHTML = ""
})

function createFrameHost(): {
  win: Window
  doc: Document
  reports: Record<string, unknown>[]
} {
  const iframe = document.createElement("iframe")
  document.body.appendChild(iframe)
  const win = iframe.contentWindow as Window
  const reports: Record<string, unknown>[] = []
  const parentLike = win.parent as unknown as {
    postMessage: (data: unknown, target: string) => void
  }
  parentLike.postMessage = (data) => {
    if (typeof data === "object" && data !== null) {
      reports.push(data as Record<string, unknown>)
    }
  }
  return { win, doc: win.document, reports }
}

function evalInFrame(win: Window, script: string): void {
  ;(win as unknown as { eval: (source: string) => void }).eval(script)
}

/** jsdom's MouseEvent constructor lives on the window object; the DOM
 * `Window` type does not expose constructors, so reach it through the
 * global-constructor view of the same object. */
function frameMouseEvent(
  win: Window,
  type: string,
  init?: MouseEventInit
): MouseEvent {
  const ctor = (win as unknown as typeof globalThis).MouseEvent
  return new ctor(type, init)
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("base64")
}

describe("frame script CSP hashes", () => {
  it("pins the exact hash of every inlined frame script and no unsafe-inline", () => {
    const confPath = path.resolve(process.cwd(), "src-tauri/tauri.conf.json")
    const conf = JSON.parse(readFileSync(confPath, "utf8")) as {
      app: { security: { csp: Record<string, string> } }
    }
    const scriptSrc = conf.app.security.csp["script-src"] ?? ""
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    for (const script of [RESIZE_SCRIPT, FIND_SCRIPT, LINK_SCRIPT]) {
      expect(scriptSrc).toContain(`'sha256-${sha256(script)}'`)
    }
  })

  it("keeps raw-script protocol literals in lockstep with exported constants", () => {
    for (const literal of [
      EMAILER_FIND_COMMAND_TYPE,
      EMAILER_FIND_STATE_TYPE,
      EMAILER_FIND_OPEN_TYPE,
      EMAILER_FIND_ESCAPE_TYPE,
      EMAILER_FIND_MARK_ATTR,
      EMAILER_FIND_ACTIVE_ATTR,
    ]) {
      expect(FIND_SCRIPT).toContain(JSON.stringify(literal))
    }
    expect(FIND_SCRIPT).toContain(String(MAX_FIND_MATCHES))
    expect(LINK_SCRIPT).toContain(JSON.stringify(EMAILER_LINK_MESSAGE_TYPE))
    expect(RESIZE_SCRIPT).toContain(JSON.stringify(EMAILER_RESIZE_MESSAGE_TYPE))
  })
})

describe("raw frame scripts", () => {
  it("resize script reports the frame height to the parent", () => {
    const { win, reports } = createFrameHost()
    evalInFrame(win, RESIZE_SCRIPT)
    expect(reports.length).toBeGreaterThan(0)
    expect(reports[0]?.type).toBe(EMAILER_RESIZE_MESSAGE_TYPE)
    expect(typeof reports[0]?.height).toBe("number")
  })

  it("link script intercepts clicks and reports hover/click/leave with source text", () => {
    const { win, doc, reports } = createFrameHost()
    doc.body.innerHTML =
      '<p><a href="https://example.com/a?utm_source=x">Visit example</a></p>'
    evalInFrame(win, LINK_SCRIPT)
    const anchor = doc.querySelector("a") as HTMLAnchorElement

    const over = frameMouseEvent(win, "mouseover", { bubbles: true })
    anchor.dispatchEvent(over)
    expect(reports).toContainEqual({
      type: EMAILER_LINK_MESSAGE_TYPE,
      kind: "hover",
      href: "https://example.com/a?utm_source=x",
      text: "Visit example",
    })

    // Moving within the same anchor does not produce duplicate hover
    // reports; leaving it reports "leave".
    anchor.dispatchEvent(frameMouseEvent(win, "mouseover", { bubbles: true }))
    anchor.dispatchEvent(
      frameMouseEvent(win, "mouseout", {
        bubbles: true,
        relatedTarget: doc.body,
      })
    )
    expect(
      reports.filter((report) => report.kind === "hover").length
    ).toBe(1)
    expect(reports).toContainEqual({
      type: EMAILER_LINK_MESSAGE_TYPE,
      kind: "leave",
      href: "https://example.com/a?utm_source=x",
      text: "Visit example",
    })

    const click = frameMouseEvent(win, "click", {
      bubbles: true,
      cancelable: true,
    })
    anchor.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    expect(reports).toContainEqual({
      type: EMAILER_LINK_MESSAGE_TYPE,
      kind: "click",
      href: "https://example.com/a?utm_source=x",
      text: "Visit example",
    })
  })

  it("link script leaves clicks outside anchors alone", () => {
    const { win, doc, reports } = createFrameHost()
    doc.body.innerHTML = "<p>Plain text</p>"
    evalInFrame(win, LINK_SCRIPT)
    const click = frameMouseEvent(win, "click", {
      bubbles: true,
      cancelable: true,
    })
    doc.body.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(false)
    expect(reports).toEqual([])
  })
})
