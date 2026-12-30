/**
 * Email link safety + destination cleanup (parity round 4).
 *
 * The reading pane intercepts clicks inside the sandboxed email frame and
 * routes every destination through this module before opening it:
 * - tracking parameters (utm_*, fbclid, gclid, …) are stripped unless the
 *   destination is an unsubscribe / view-in-browser style link or a known
 *   security-wrapper domain (those need their parameters to work);
 * - anchor text that claims a different site than the href triggers a
 *   confirmation ("mismatch"), as do credentials embedded in the URL and
 *   internationalized (punycode) hosts;
 * - only http(s), mailto: and tel: links are openable — anything else is
 *   blocked outright (scheme-smuggling defense in depth on top of the
 *   sanitizer).
 *
 * Pure string/URL logic — no DOM, no I/O.
 */

export type EmailLinkWarning =
  | "mismatch"
  | "punycode"
  | "credentials"
  | "unsupported"

export interface ClassifiedEmailLink {
  /** The URL to open, with tracking parameters removed when applicable.
   * Empty when the link is unsupported and must not be opened. */
  href: string
  /** Human-readable destination for the confirmation/preview UI (no
   * credentials, protocol-relative, truncated). */
  display: string
  /** Warning the UI must confirm before opening; null opens directly. */
  warning: EmailLinkWarning | null
}

const TRACKING_PARAM_RE =
  /^(?:utm_[a-z0-9_]*|fbclid|gclid|dclid|gbraid|wbraid|msclkid|yclid|igshid|mc_cid|mc_eid|mkt_tok|_ga|_gl|vero_id|vero_conv|oly_anon_id|oly_enc_id|wickedid|s_cid)$/i

/** Hosts whose links depend on tracking-ish parameters to function. */
const PRESERVE_HOST_SUFFIXES = [
  "list-manage.com",
  "mailchi.mp",
  "safelinks.protection.outlook.com",
  "urldefense.proofpoint.com",
  "urldefense.com",
  "linkprotect.cudasvc.com",
]

/** Path markers for links that must keep their query intact (unsubscribe
 * and view-in-browser links authenticate the recipient via those tokens). */
const PRESERVE_PATH_RE =
  /(?:unsubscribe|opt-?out|view[-_]?in[-_]?browser|view[-_]?online|emailpreferences|preferences)/i

function isHttpUrl(url: URL): boolean {
  return url.protocol === "http:" || url.protocol === "https:"
}

function preservesTrackingParams(url: URL): boolean {
  const host = url.hostname.toLowerCase()
  if (
    PRESERVE_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    )
  ) {
    return true
  }
  if (PRESERVE_PATH_RE.test(url.pathname)) return true
  for (const key of url.searchParams.keys()) {
    if (/unsubscribe/i.test(key)) return true
  }
  return false
}

/**
 * Remove known click-tracking query parameters from an http(s) URL.
 * Returns the input unchanged for non-web URLs, unparseable values, and
 * destinations that need their parameters (unsubscribe / view-in-browser
 * links, security wrappers).
 */
export function cleanTrackingUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return raw
  }
  if (!isHttpUrl(url) || preservesTrackingParams(url)) return raw
  const keys = [...url.searchParams.keys()]
  let changed = false
  for (const key of keys) {
    if (TRACKING_PARAM_RE.test(key)) {
      url.searchParams.delete(key)
      changed = true
    }
  }
  return changed ? url.toString() : raw
}

/** Normalize a host for text-vs-destination comparison: lowercase, strip a
 * leading www., and drop a trailing dot. */
function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "")
}

/** A bare domain (labels + 2+ alpha TLD), optionally with a path. */
const BARE_DOMAIN_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:[/?#:]|$)/i

/** Every http(s) URL mentioned in anchor text. */
const URL_IN_TEXT_RE = /https?:\/\/\S+/gi

/** The host the anchor text claims to point at, or null when the text is
 * not a URL/domain claim. */
function claimedHostFromText(anchorText: string): string | null {
  const collapsed = anchorText.trim().replace(/\s+/g, " ")
  if (!collapsed) return null
  const fullUrl = collapsed.match(URL_IN_TEXT_RE)?.[0]
  if (fullUrl) {
    try {
      return new URL(fullUrl.replace(/[.,;:!?)\]}'"»”]+$/, "")).hostname
    } catch {
      return null
    }
  }
  if (BARE_DOMAIN_RE.test(collapsed)) {
    const host = collapsed.split(/[/?#:]/, 1)[0] ?? ""
    return host.includes(".") ? host : null
  }
  return null
}

/** Strip credentials and protocol for a compact destination preview;
 * truncate the middle so the domain stays recognizable. */
function formatDisplayUrl(url: URL, maxLength: number): string {
  const host = url.host
  const path = `${url.pathname === "/" ? "" : url.pathname}${url.search}${url.hash}`
  const text = `${host}${path}`
  if (text.length <= maxLength) return text
  const head = Math.max(12, Math.ceil(maxLength * 0.6))
  const tail = Math.max(8, maxLength - head - 1)
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`
}

/**
 * Classify one link click inside an email:
 * - unsupported schemes → warning "unsupported" and empty href (never open);
 * - http(s) → tracking params cleaned; warnings for embedded credentials,
 *   anchor text naming a different host, or a punycode host;
 * - mailto:/tel: → allowed with no warning.
 */
export function classifyEmailLink(
  rawHref: string,
  anchorText: string,
  maxDisplayLength = 96
): ClassifiedEmailLink {
  const trimmed = rawHref.trim()
  if (!trimmed) {
    return {
      href: "",
      display: "(empty link)",
      warning: "unsupported",
    }
  }
  if (/^(?:mailto|tel):/i.test(trimmed)) {
    const hasControl = [...trimmed].some((ch) => {
      const code = ch.charCodeAt(0)
      return code <= 0x1f || code === 0x7f
    })
    if (hasControl) {
      return {
        href: "",
        display: "(invalid link)",
        warning: "unsupported",
      }
    }
    const display =
      trimmed.length <= maxDisplayLength
        ? trimmed
        : `${trimmed.slice(0, maxDisplayLength - 1)}…`
    return { href: trimmed, display, warning: null }
  }
  const cleaned = cleanTrackingUrl(trimmed)
  let url: URL
  try {
    url = new URL(cleaned)
  } catch {
    return {
      href: "",
      display: trimmed.slice(0, maxDisplayLength),
      warning: "unsupported",
    }
  }
  if (!isHttpUrl(url)) {
    return {
      href: "",
      display: trimmed.slice(0, maxDisplayLength),
      warning: "unsupported",
    }
  }
  const hadCredentials = url.username.length > 0 || url.password.length > 0
  let safeHref = cleaned
  if (hadCredentials) {
    const withoutCredentials = new URL(url.toString())
    withoutCredentials.username = ""
    withoutCredentials.password = ""
    safeHref = withoutCredentials.toString()
    url = withoutCredentials
  }
  const display = formatDisplayUrl(url, maxDisplayLength)
  const claimed = claimedHostFromText(anchorText)
  const mismatch =
    claimed !== null &&
    normalizeHost(claimed) !== normalizeHost(url.hostname)
  const punycode = url.hostname
    .toLowerCase()
    .split(".")
    .some((label) => label.startsWith("xn--"))
  const warning: EmailLinkWarning | null = hadCredentials
    ? "credentials"
    : mismatch
      ? "mismatch"
      : punycode
        ? "punycode"
        : null
  return { href: safeHref, display, warning }
}

/** Compact destination preview for the hover status strip; returns null
 * for unsupported/non-openable links. */
export function previewLinkDestination(rawHref: string): string | null {
  const classified = classifyEmailLink(rawHref, "")
  return classified.warning === "unsupported" ? null : classified.display
}

/** Short destination text (no credentials) for callers that have a URL but
 * no anchor text (e.g. a status preview after classification). */
export function formatLinkDestination(
  rawHref: string,
  maxLength = 96
): string {
  return classifyEmailLink(rawHref, "", maxLength).display
}
