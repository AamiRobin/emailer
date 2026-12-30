import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { openUrl as openInBrowser } from "@tauri-apps/plugin-opener"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { sanitizeEmailHtml } from "@/services/renderer/sanitize"
import {
  classifyEmailLink,
  previewLinkDestination,
  type ClassifiedEmailLink,
} from "@/services/renderer/links"
import { FIND_SCRIPT, LINK_SCRIPT, RESIZE_SCRIPT } from "./frame-scripts"
import {
  EMAILER_FIND_ACTIVE_ATTR,
  EMAILER_FIND_OPEN_TYPE,
  EMAILER_FIND_MARK_ATTR,
  FindSessionContext,
  isFindFrameRequest,
  isFindFrameState,
} from "./find-session"

/**
 * Sandboxed email body frame (task 7.2, design D7).
 *
 * Security model — why this exact sandbox attribute:
 * - `allow-scripts` is required because auto-resize needs a tiny script
 *   running INSIDE the frame (ResizeObserver → postMessage). Cross-origin
 *   alternatives (parent-side ResizeObserver, polling scrollHeight) are
 *   impossible without same-origin access, which is exactly what we refuse
 *   to grant.
 * - `allow-same-origin` is deliberately ABSENT: the frame runs in an opaque
 *   origin. Content scripts can postMessage outward (the only channel we
 *   listen to, validated against `event.source === contentWindow`) but
 *   cannot touch host DOM, storage, cookies, or the parent window.
 * - `allow-popups allow-popups-to-escape-sandbox` keeps sanitized
 *   target="_blank" anchors workable if the injected link controller ever
 *   fails to load. The controller intercepts clicks in the frame and
 *   reports them to the shell (frame-scripts/link.js): the shell cleans
 *   tracking parameters, warns on deceptive destinations and opens safe
 *   links via the OS opener — the user never navigates the host webview
 *   from email content.
 * Email content styles inside the frame are the ui-guide's documented
 * style-isolation exception (c). Token *values* are read from the host
 * document whenever the frame document is built — on content changes AND
 * on light/dark flips (the frame observes the host theme) — so the frame
 * tracks the active theme without sharing a CSS scope.
 *
 * Find-in-message (task 1.1, design D5): the frame also runs the search —
 * the shell cannot mirror this document (opaque origin), so the injected
 * controller highlights matches, reports counts and navigates on command
 * over the same postMessage channel. Search is purely local DOM work: no
 * fetch, no image unblocking, no network of any kind. The frame scripts
 * are raw files imported verbatim (frame-scripts/) so their CSP hashes
 * stay byte-identical across dev and production builds; tests execute
 * the exact strings in jsdom (jsdom does not run srcdoc scripts).
 */

/** postMessage contract: { type: EMAILER_RESIZE_MESSAGE_TYPE, height: px }. */
export const EMAILER_RESIZE_MESSAGE_TYPE = "emailer-resize"

/** postMessage contract: { type: EMAILER_LINK_MESSAGE_TYPE, kind, href, text }. */
export const EMAILER_LINK_MESSAGE_TYPE = "emailer-link"

/** Height floor so empty/loading bodies never collapse to zero. */
export const MIN_EMAIL_FRAME_HEIGHT = 120

/**
 * Upper clamp for the frame's reported height: the value comes from the
 * (sanitized, sandboxed) mail document, but a hostile message can still
 * declare a huge layout. Beyond this the frame itself scrolls, so the
 * reading pane can never be pushed off-screen.
 */
export const MAX_EMAIL_FRAME_HEIGHT = 20_000

const SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox"

/** Highlight styling for find marks: neutral yellow for matches, orange
 * for the active one (works on light and dark backgrounds alike). */
const FIND_MARK_CSS =
  `mark[${EMAILER_FIND_MARK_ATTR}] { background-color: rgba(250, 204, 21, 0.5); color: #111827; }` +
  `mark[${EMAILER_FIND_MARK_ATTR}][${EMAILER_FIND_ACTIVE_ATTR}] { background-color: #fb923c; color: #111827; }`

function readHostToken(name: string): string {
  if (typeof window === "undefined") return ""
  return window
    .getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim()
}

/**
 * Observe the host theme (the `dark` class on <html>) so theme flips can
 * rebuild the frame document. useSyncExternalStore keeps this to one
 * subscription per mounted frame with no setState-in-render: the store is
 * the documentElement class attribute, watched via a MutationObserver that
 * is disconnected on unmount.
 */
function useIsDarkTheme(): boolean {
  const subscribe = useCallback((onStoreChange: () => void) => {
    const observer = new MutationObserver(onStoreChange)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    })
    return () => observer.disconnect()
  }, [])
  return useSyncExternalStore(
    subscribe,
    () => document.documentElement.classList.contains("dark"),
    () => false
  )
}

/**
 * Compose the frame document: sanitized content + theme values read from
 * the host tokens at build time + base typography + the resize reporter
 * (+ the find controller for message frames). Fallback colors only apply
 * where tokens are unreadable (tests/SSR); in the app the host document
 * always defines them.
 */
function buildFrameDocument(
  html: string,
  isDark: boolean,
  monospace: boolean
): string {
  const background = readHostToken("--background") || "#ffffff"
  const foreground = readHostToken("--foreground") || "#1f2328"
  const fontFamily = monospace
    ? readHostToken("--font-mono") || "ui-monospace, SFMono-Regular, monospace"
    : readHostToken("--font-sans") || "'Inter Variable', sans-serif"
  const colorScheme = isDark ? "dark" : "light"
  return [
    '<!doctype html><html><head><meta charset="utf-8"><style>',
    ":root { color-scheme: ",
    colorScheme,
    "; --background: ",
    background,
    "; --foreground: ",
    foreground,
    "; }",
    "html, body { margin: 0; padding: 0; background: transparent; }",
    "body { color: var(--foreground); font-family: ",
    fontFamily,
    "; font-size: 14px; line-height: 1.6; overflow-wrap: break-word; }",
    "blockquote { margin: 0.75em 0; padding: 0.1em 0 0.1em 0.85em; border-left: 2px solid ",
    isDark ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.15)",
    "; opacity: 0.85; }",
    "img { max-width: 100%; height: auto; }",
    html.includes("data-original-src")
      ? "img[data-original-src] { display: none; }"
      : "",
    // Marker emitted by renderPlainTextAsHtml (services/renderer/plain-text).
    "[data-emailer-plaintext] { white-space: pre-wrap; }",
    FIND_MARK_CSS,
    "</style></head><body>",
    html,
    "<script>",
    RESIZE_SCRIPT,
    "</script>",
    monospace
      ? ""
      : `<script>${FIND_SCRIPT}</script><script>${LINK_SCRIPT}</script>`,
    "</body></html>",
  ].join("")
}

function isResizeMessage(data: unknown): data is { height: number } {
  if (typeof data !== "object" || data === null) return false
  const message = data as { type?: unknown; height?: unknown }
  return (
    message.type === EMAILER_RESIZE_MESSAGE_TYPE &&
    typeof message.height === "number" &&
    Number.isFinite(message.height)
  )
}

export interface SafeEmailFrameProps {
  /**
   * Opens an external link (defaults to the Tauri opener plugin). Injectable
   * for tests and alternate hosts.
   */
  openUrl?: (url: string) => void | Promise<void>
  /**
   * Email body HTML — already sanitized (e.g. `sanitizeEmailHtml(...)` from
   * services/renderer, with whatever image policy task 7.3 applied) or the
   * output of `renderPlainTextAsHtml(...)`. Re-sanitized here idempotently
   * as defense in depth, with `blockRemoteImages: false` so an image
   * decision already made upstream is never silently reversed.
   */
  html: string
  /** Extra classes for the iframe element (layout/spacing only). */
  className?: string
  /**
   * "message" (default) renders email content and joins the find-in-
   * message session (task 1.1) when one is provided above. "source"
   * (task 1.2) renders already-escaped raw text inert — monospace, no
   * HTML execution, no remote loads, and deliberately NO find controller
   * (the source dialog is not part of the reading pane's session).
   */
  variant?: "message" | "source"
}

export function SafeEmailFrame({
  html,
  className,
  variant = "message",
  openUrl,
}: SafeEmailFrameProps) {
  // Key the content component by html: a body change remounts the frame, so
  // height restarts at the floor and the freshly loaded document reports its
  // real height through the injected reporter — no stale sizing, no
  // setState-in-effect cascades.
  return (
    <FrameContent
      key={html}
      html={html}
      className={className}
      variant={variant}
      openUrl={openUrl}
    />
  )
}

/** Default external-link opener: the Tauri opener plugin (the opener
 * capability already grants http/https/mailto/tel). */
async function defaultOpenUrl(url: string): Promise<void> {
  await openInBrowser(url)
}

interface LinkFrameMessage {
  kind: "click" | "hover" | "leave"
  href: string
  text: string
}

function isLinkMessage(data: unknown): data is LinkFrameMessage {
  if (typeof data !== "object" || data === null) return false
  const message = data as Record<string, unknown>
  return (
    message.type === EMAILER_LINK_MESSAGE_TYPE &&
    (message.kind === "click" ||
      message.kind === "hover" ||
      message.kind === "leave") &&
    typeof message.href === "string" &&
    typeof message.text === "string"
  )
}

interface PendingLink extends ClassifiedEmailLink {
  text: string
}

function FrameContent({
  html,
  className,
  variant,
  openUrl,
}: SafeEmailFrameProps & { variant: "message" | "source" }) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(MIN_EMAIL_FRAME_HEIGHT)
  const [hoverDestination, setHoverDestination] = useState<string | null>(
    null
  )
  const [pendingLink, setPendingLink] = useState<PendingLink | null>(null)
  // The host theme is a memo input: a light/dark flip rebuilds srcDoc so
  // the injected token values (text/background colors) never go stale.
  const isDark = useIsDarkTheme()
  // The thread's find session, when the frame is part of the reading pane
  // (context is null in popouts and the source dialog → no find support).
  const session = useContext(FindSessionContext)
  const monospace = variant === "source"
  const findEnabled = variant === "message" && session !== null
  const findSessionRef = useRef(session)
  useEffect(() => {
    findSessionRef.current = session
  }, [session])
  const frameIdRef = useRef<string | null>(null)

  const srcDoc = useMemo(
    () =>
      buildFrameDocument(
        sanitizeEmailHtml(html, { blockRemoteImages: false }),
        isDark,
        monospace
      ),
    [html, isDark, monospace]
  )

  // Join the find session for the frame's lifetime: the handle posts
  // commands into THIS frame's contentWindow; the id correlates the
  // frame's reports back to its count slot (insertion order = document
  // order, which is the global match order). srcDoc is a dependency on
  // purpose: a theme flip rebuilds the frame document, the reload wipes
  // the frame controller's marks and seq state, and re-running the effect
  // re-registers — registerFrame posts the live round's term to a frame
  // joining an open round, so the fresh document re-joins mid-search.
  // The cleanup unregisters exactly the previous id once per cycle, so
  // the session never double-counts the frame.
  useEffect(() => {
    if (!findEnabled || !session) return
    const frame = frameRef.current
    if (!frame) return
    const id = session.registerFrame({
      post: (command) => {
        frame.contentWindow?.postMessage(command, "*")
      },
    })
    frameIdRef.current = id
    return () => {
      frameIdRef.current = null
      session.unregisterFrame(id)
    }
  }, [findEnabled, session, srcDoc])

  // Single listener for the frame's lifetime: the iframe element (and thus
  // contentWindow) survives html-prop changes, only its document reloads.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      // Only accept messages authored by THIS frame — a hostile page
      // elsewhere in the app (or another frame spoofing the payload) is
      // filtered by identity, not by content.
      const frame = frameRef.current
      if (!frame || event.source !== frame.contentWindow) return
      if (isResizeMessage(event.data)) {
        setHeight(
          Math.min(
            Math.max(Math.ceil(event.data.height), MIN_EMAIL_FRAME_HEIGHT),
            MAX_EMAIL_FRAME_HEIGHT
          )
        )
        return
      }
      if (isLinkMessage(event.data)) {
        const { kind, href, text } = event.data
        if (kind === "hover") {
          setHoverDestination(previewLinkDestination(href))
          return
        }
        if (kind === "leave") {
          setHoverDestination(null)
          return
        }
        setHoverDestination(null)
        const classified = classifyEmailLink(href, text)
        if (classified.warning === null) {
          const opener = openUrl ?? defaultOpenUrl
          void Promise.resolve(opener(classified.href)).catch((error) => {
            console.warn("[safe-email-frame] failed to open link", error)
          })
        } else {
          setPendingLink({ ...classified, text })
        }
        return
      }
      // Find traffic (task 1.1): reports aggregate into the session, key
      // requests reach the reading pane's open/escape hooks.
      if (!findSessionRef.current) return
      if (isFindFrameState(event.data)) {
        const id = frameIdRef.current
        if (id !== null) findSessionRef.current.handleFrameState(id, event.data)
        return
      }
      if (isFindFrameRequest(event.data)) {
        if (event.data.type === EMAILER_FIND_OPEN_TYPE) {
          findSessionRef.current.openRequest()
        } else {
          findSessionRef.current.escapeRequest()
        }
      }
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [openUrl])

  function openPendingLink(): void {
    if (!pendingLink || pendingLink.warning === "unsupported") {
      setPendingLink(null)
      return
    }
    const href = pendingLink.href
    setPendingLink(null)
    const opener = openUrl ?? defaultOpenUrl
    void Promise.resolve(opener(href)).catch((error) => {
      console.warn("[safe-email-frame] failed to open link", error)
    })
  }

  const pendingWarning = pendingLink?.warning ?? null
  return (
    <div className="relative w-full">
      <iframe
        ref={frameRef}
        title="Email content"
        sandbox={SANDBOX}
        srcDoc={srcDoc}
        style={{ height }}
        className={cn("block w-full border-0 bg-transparent", className)}
      />
      {hoverDestination !== null && (
        <div
          data-testid="link-destination"
          title={hoverDestination}
          className="pointer-events-none absolute bottom-1.5 left-2 max-w-[calc(100%-1rem)] truncate rounded-md border bg-popover px-2 py-0.5 text-xs text-popover-foreground shadow-sm"
        >
          {hoverDestination}
        </div>
      )}
      <Dialog
        open={pendingLink !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLink(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {pendingWarning === "unsupported"
                ? "Link blocked"
                : pendingWarning === "mismatch"
                  ? "This link goes somewhere else"
                  : pendingWarning === "punycode"
                    ? "Check this international address"
                    : "Check this link before opening"}
            </DialogTitle>
            <DialogDescription>
              {pendingWarning === "unsupported"
                ? "This link uses an address Emailer can't open safely."
                : pendingWarning === "mismatch"
                  ? "The link text names a different site than the address it actually opens."
                  : pendingWarning === "punycode"
                    ? "This site name uses international characters, shown here in ASCII. Verify it before continuing."
                    : "The address contains sign-in details before the site name. Emailer removed them from the destination shown below."}
            </DialogDescription>
          </DialogHeader>
          {pendingLink && (
            <div className="grid gap-2 rounded-lg border bg-muted/40 p-3 text-xs">
              <div className="grid gap-0.5">
                <span className="text-muted-foreground">Link text</span>
                <span className="break-words text-foreground">
                  {pendingLink.text.trim() || pendingLink.href}
                </span>
              </div>
              <div className="grid gap-0.5">
                <span className="text-muted-foreground">Destination</span>
                <span
                  data-testid="link-confirm-destination"
                  className="break-all font-mono text-foreground"
                >
                  {pendingLink.display}
                </span>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingLink(null)}>
              Cancel
            </Button>
            {pendingWarning !== "unsupported" && (
              <Button data-testid="link-confirm-open" onClick={openPendingLink}>
                Open link
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
