import type { EmailImportance } from "./types"

/**
 * Normalize a message's importance from its `Importance` and `X-Priority`
 * headers. Both are optional and senders disagree on which they set:
 *
 * - `Importance`: "high" / "low" / "normal" (case-insensitive; the
 *   "1"/"2"/"4"/"5" shorthand some clients emit is also accepted).
 * - `X-Priority`: "1 (Highest)" .. "5 (Lowest)"; 1-2 = high, 4-5 = low,
 *   3 = normal. The first digit wins.
 *
 * Returns undefined for normal/unspecified values so callers never store a
 * meaningless "normal" marker.
 */
export function parseImportanceHeaders(
  importance: string | null | undefined,
  xPriority?: string | null | undefined
): EmailImportance | undefined {
  if (importance) {
    const value = importance.trim().toLowerCase()
    if (value === "high" || value === "1" || value === "2") return "high"
    if (value === "low" || value === "4" || value === "5") return "low"
    // An explicit "normal" still lets X-Priority refine the verdict.
  }
  if (xPriority) {
    const digit = /^\s*([1-5])/.exec(xPriority)?.[1]
    if (digit === "1" || digit === "2") return "high"
    if (digit === "4" || digit === "5") return "low"
  }
  return undefined
}

/** Normalize a stored/wire importance value ("high" | "low"), else undefined. */
export function normalizeImportance(
  value: string | null | undefined
): EmailImportance | undefined {
  if (!value) return undefined
  const normalized = value.trim().toLowerCase()
  return normalized === "high" || normalized === "low"
    ? (normalized as EmailImportance)
    : undefined
}
