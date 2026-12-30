import {
  isEmptyQuery,
  parseSearchQuery,
  type ParsedQuery,
  type RelativeAge,
} from "../search/parser"
import type { IngestionEvent } from "./ingestion"

/**
 * Rule criteria matching (task 11.2, design D5).
 *
 * Criteria reuse the SEARCH OPERATOR LANGUAGE — the same grammar the
 * search box takes, parsed by the same parseSearchQuery (search/parser.ts)
 * so there is one source of truth for the syntax. At INGESTION the
 * predicates are evaluated per message, in JS, against the freshly
 * inserted message (the event the sync engines hand the hook); task 11.4's
 * "apply now" runs the same language over stored messages through the SQL
 * query-builder instead. The two substrates share the parser, so a rule's
 * criteria read exactly like the search that would find the mail.
 *
 * Per-operator semantics (mirrors query-builder.ts, narrowed to ONE
 * message instead of "some message in the thread"):
 * - `from:` — substring (case-insensitive) of the From address OR the From
 *   display name.
 * - `to:` — substring of the serialized to/cc/bcc contact JSON (the same
 *   arrays query-builder LIKEs), so names and addresses both match.
 * - `subject:` — substring of the subject.
 * - `label:` — matches a label NAME exactly (case-insensitive) or as its
 *   trailing "/segment" leaf: `label:receipts` matches "Receipts" and
 *   "Finance/Receipts", not "Receipts/2024". Gmail: the message's label
 *   names resolved through the labels table; imap: the folder path (the
 *   folder label's name — one label per folder).
 * - `has:attachment` — the inserted message has attachment parts.
 * - `is:unread` — the inserted message is unread; `is:starred` — it is
 *   flagged.
 * - `larger:` / `smaller:` — the INSERTED message's own size estimate
 *   against the parsed byte threshold (k/m suffixes, bare = bytes). A
 *   message without a size estimate satisfies neither operator — a
 *   size-only rule is a no-op on such mail. Negated bounds run on the
 *   exclusion side (any hit rules the message out), and an unsized
 *   message can never hit, so it passes `-larger:` / `-smaller:`.
 * - `before:` / `after:` — the inserted message's date against the
 *   UTC-midnight boundary (before: exclusive, after: inclusive); negated
 *   bounds exclude messages on their side of the boundary.
 * - free text — each term is a substring of the subject OR the snippet.
 * - NEGATION — a leading `-` flips any of the above into an exclusion
 *   (the same parser produces the negated fields): the message is ruled
 *   OUT when a negated predicate matches. Negation-only criteria are
 *   valid — they match every arrival except the excluded set (unlike a
 *   criteria-less rule, which parseRuleCriteria nulls out).
 *
 * Combination semantics — the ONE deliberate divergence from search-box
 * behavior, kept rule-friendly and documented here: multiple values of the
 * SAME operator are OR-ed ("from:a@x from:b@x" = mail from either sender —
 * under search AND-semantics a single From can never satisfy both, which
 * would silently make such a rule dead), while DIFFERENT operators (and
 * each free-text term) are AND-ed. The same rule runs WITHIN each
 * polarity: positive values of an operator OR together, negated values OR
 * together (any hit excludes), and every polarity boundary is AND-ed.
 * Criteria that parse to no predicate at all (empty/bare `key:` tokens)
 * match NOTHING — parseRuleCriteria returns null so a criteria-less rule
 * can never fire on every message.
 *
 * Criteria are evaluated against the message AS IT ARRIVED, before any
 * rule action runs — deterministic and order-independent (a mark_read rule
 * does not stop a later `is:unread` rule from matching the same message);
 * the notification suppression, by contrast, derives from the FINAL state
 * after all matching rules ran (see rules/ingestion.ts).
 */

/**
 * Parse a stored criteria_json value into the shared ParsedQuery AST.
 * Canonical storage is `{"query": "<raw query>"}` (rules/db.ts); a bare
 * JSON string is tolerated. Returns null (never throws) for anything
 * unusable — corrupt or criteria-less rules are skipped with a warning
 * rather than breaking ingestion.
 */
export function parseRuleCriteria(criteriaJson: string): ParsedQuery | null {
  let stored: unknown
  try {
    stored = JSON.parse(criteriaJson)
  } catch (error) {
    console.warn("[rules] criteria_json is not valid JSON; rule skipped", error)
    return null
  }
  const raw =
    typeof stored === "string"
      ? stored
      : typeof stored === "object" &&
          stored !== null &&
          typeof (stored as { query?: unknown }).query === "string"
        ? (stored as { query: string }).query
        : null
  if (raw === null) {
    console.warn('[rules] criteria_json must be {"query": "…"}; rule skipped')
    return null
  }
  const parsed = parseSearchQuery(raw)
  // No predicate at all → matches nothing (see the module comment): a
  // criteria-less rule must not fire on every message.
  return isEmptyQuery(parsed) ? null : parsed
}

/**
 * The condition-operator vocabulary, as the natural-language rule assist
 * (parity-round-2 task 2.5, design D9) names it in its fixed prompt.
 * Single source of truth by construction: the rule-assist prompt composes
 * from this list, and the rule-assist tests probe each entry through
 * parseSearchQuery so an operator the parser ever stops recognizing (or a
 * description that drifted from its semantics) fails a test instead of
 * silently teaching the model a fiction. The rules engine remains the
 * actual schema — this list describes it, it does not define it.
 */
export interface RuleConditionOperator {
  /** The operator token as the search grammar spells it (no value). */
  token: string
  /** What the value matches, in prompt-facing wording. */
  matches: string
  /** Example value shown in the prompt's grammar line. */
  example: string
}

export const RULE_CONDITION_OPERATORS: readonly RuleConditionOperator[] = [
  {
    token: "from:",
    matches: "the sender address or display name contains the value",
    example: "from:news@shop.example",
  },
  {
    token: "to:",
    matches: "any To/Cc/Bcc recipient contains the value",
    example: "to:team@example.com",
  },
  {
    token: "subject:",
    matches: "the subject contains the value",
    example: "subject:invoice",
  },
  {
    token: "label:",
    matches:
      "the message has a label whose name equals the value or ends with '/<value>'",
    example: "label:receipts",
  },
  {
    token: "filename:",
    matches: "an attachment filename contains the value",
    example: "filename:invoice",
  },
  {
    token: "in:",
    matches:
      "the message is in that folder/scope (inbox, sent, drafts, archive, spam, trash, starred) or label",
    example: "in:inbox",
  },
  {
    token: "newer_than:",
    matches: "the message date is within the last <N>d/m/y",
    example: "newer_than:7d",
  },
  {
    token: "older_than:",
    matches: "the message date is older than <N>d/m/y",
    example: "older_than:1y",
  },
  {
    token: "rfc822msgid:",
    matches: "the Message-ID header equals the value (angle brackets optional)",
    example: "rfc822msgid:abc@example.com",
  },
  {
    token: "has:attachment",
    matches: "the message has attachment parts (no value)",
    example: "has:attachment",
  },
  {
    token: "is:unread",
    matches: "the message is unread on arrival (no value)",
    example: "is:unread",
  },
  {
    token: "is:starred",
    matches: "the message is starred (no value)",
    example: "is:starred",
  },
  {
    token: "larger:",
    matches: "the message size exceeds the byte threshold (k/m suffixes ok)",
    example: "larger:10m",
  },
  {
    token: "smaller:",
    matches: "the message size is under the byte threshold (k/m suffixes ok)",
    example: "smaller:500k",
  },
  {
    token: "before:",
    matches: "the arrival date is before the YYYY-MM-DD boundary (exclusive)",
    example: "before:2026-01-01",
  },
  {
    token: "after:",
    matches:
      "the arrival date is on or after the YYYY-MM-DD boundary (inclusive)",
    example: "after:2026-01-01",
  },
] as const

/** Case-insensitive substring; null/undefined never matches. */
function containsIgnoreCase(
  haystack: string | null | undefined,
  needle: string
): boolean {
  if (!haystack) return false
  return haystack.toLowerCase().includes(needle.toLowerCase())
}

/** Label leaf match — the exact convention of the search label: operator
 * (query-builder.ts) and the notification rules' matchesLabel. */
function matchesLabelName(ruleValue: string, labelName: string): boolean {
  const value = ruleValue.toLowerCase()
  const name = labelName.toLowerCase()
  return name === value || name.endsWith(`/${value}`)
}

/** An operator with no values is satisfied vacuously; otherwise ANY value
 * matching counts (the OR-within-operator rule). */
function anyOf(
  values: readonly string[],
  test: (value: string) => boolean
): boolean {
  return values.length === 0 || values.some(test)
}

/**
 * Evaluate one arrival event against parsed criteria. Same-operator values
 * OR, different operators AND (see the module comment), and every negated
 * predicate must NOT match. Pure — the hook calls it per message × rule
 * with no I/O.
 */
export function messageMatchesCriteria(
  event: IngestionEvent,
  parsed: ParsedQuery
): boolean {
  const fromHit = anyOf(
    parsed.from,
    (value) =>
      containsIgnoreCase(event.fromAddress, value) ||
      containsIgnoreCase(event.fromName, value)
  )
  if (!fromHit) return false
  const toHit = anyOf(
    parsed.to,
    (value) =>
      containsIgnoreCase(event.toJson, value) ||
      containsIgnoreCase(event.ccJson, value) ||
      containsIgnoreCase(event.bccJson, value)
  )
  if (!toHit) return false
  if (
    !anyOf(parsed.subject, (value) => containsIgnoreCase(event.subject, value))
  ) {
    return false
  }
  if (
    !anyOf(parsed.labels, (value) =>
      event.labelNames.some((name) => matchesLabelName(value, name))
    )
  ) {
    return false
  }
  if (parsed.hasAttachment && !event.hasAttachments) return false
  if (parsed.isUnread && event.isRead) return false
  if (parsed.isStarred && !event.isStarred) return false
  const attachmentNames = event.attachmentNames ?? []
  if (
    parsed.filename.length > 0 &&
    !parsed.filename.some((value) =>
      attachmentNames.some((name) => containsIgnoreCase(name, value))
    )
  ) {
    return false
  }
  if (
    parsed.inScopes.length > 0 &&
    !parsed.inScopes.some((scope) => matchesInScope(scope, event))
  ) {
    return false
  }
  const now = Math.floor(Date.now() / 1000)
  if (
    !parsed.newerThan.every((age) => event.date >= relativeAgeBoundary(age, now)) ||
    !parsed.olderThan.every((age) => event.date < relativeAgeBoundary(age, now))
  ) {
    return false
  }
  if (
    parsed.messageIds.length > 0 &&
    !parsed.messageIds.some((id) => messageIdMatches(event.messageIdHeader, id))
  ) {
    return false
  }
  if (!sizeWithinBounds(event.sizeEstimate, parsed.larger, parsed.smaller)) {
    return false
  }
  if (!dateWithinBounds(event.date, parsed.before, parsed.after)) {
    return false
  }
  // Negated size/date — any hit excludes. A null estimate can never hit a
  // size comparison, so unsized mail passes a negated size bound (the JS
  // mirror of the search SQL's NOT EXISTS: NULL never appears inside).
  const size = event.sizeEstimate
  if (
    size !== null &&
    (parsed.negatedLarger.some((threshold) => size > threshold) ||
      parsed.negatedSmaller.some((threshold) => size < threshold))
  ) {
    return false
  }
  if (
    parsed.negatedBefore.some((boundary) => event.date < boundary) ||
    parsed.negatedAfter.some((boundary) => event.date >= boundary)
  ) {
    return false
  }
  // Free-text terms are separate predicates: every term (AND) must appear
  // in the subject or the snippet.
  if (
    !parsed.freeText.every(
      (term) =>
        containsIgnoreCase(event.subject, term) ||
        containsIgnoreCase(event.snippet, term)
    )
  ) {
    return false
  }
  // Negations — the De Morgan mirror of the checks above: any hit rules
  // the message out.
  if (
    parsed.negatedFrom.some(
      (value) =>
        containsIgnoreCase(event.fromAddress, value) ||
        containsIgnoreCase(event.fromName, value)
    )
  ) {
    return false
  }
  if (
    parsed.negatedTo.some(
      (value) =>
        containsIgnoreCase(event.toJson, value) ||
        containsIgnoreCase(event.ccJson, value) ||
        containsIgnoreCase(event.bccJson, value)
    )
  ) {
    return false
  }
  if (
    parsed.negatedSubject.some((value) =>
      containsIgnoreCase(event.subject, value)
    )
  ) {
    return false
  }
  if (
    parsed.negatedLabels.some((value) =>
      event.labelNames.some((name) => matchesLabelName(value, name))
    )
  ) {
    return false
  }
  if (parsed.negatedFlags.hasAttachment && event.hasAttachments) return false
  if (parsed.negatedFlags.isUnread && !event.isRead) return false
  if (parsed.negatedFlags.isStarred && event.isStarred) return false
  if (
    parsed.negatedFilename.some((value) =>
      attachmentNames.some((name) => containsIgnoreCase(name, value))
    )
  ) {
    return false
  }
  if (
    parsed.negatedInScopes.some((scope) => matchesInScope(scope, event))
  ) {
    return false
  }
  if (
    parsed.negatedNewerThan.some(
      (age) => event.date >= relativeAgeBoundary(age, now)
    ) ||
    parsed.negatedOlderThan.some(
      (age) => event.date < relativeAgeBoundary(age, now)
    )
  ) {
    return false
  }
  if (
    parsed.negatedMessageIds.some((id) =>
      messageIdMatches(event.messageIdHeader, id)
    )
  ) {
    return false
  }
  return parsed.negatedFreeText.every(
    (term) =>
      !containsIgnoreCase(event.subject, term) &&
      !containsIgnoreCase(event.snippet, term)
  )
}

/** The ONE message's scope membership for `in:` (known special-use roles
 * or a label/folder name with the same exact / trailing-segment rule as
 * label:). `starred` rides the flagged bit; `trash`/`spam`/`archive` and
 * the folder roles ride the engine-supplied special-use list. */
function matchesInScope(scope: string, event: IngestionEvent): boolean {
  if (scope === "anywhere") return true
  if (scope === "starred") {
    return event.isStarred || (event.specialUses ?? []).includes("starred")
  }
  if (
    scope === "inbox" ||
    scope === "sent" ||
    scope === "drafts" ||
    scope === "archive" ||
    scope === "spam" ||
    scope === "trash"
  ) {
    return (event.specialUses ?? []).includes(scope)
  }
  return event.labelNames.some((name) => matchesLabelName(scope, name))
}

/** `newer_than:` / `older_than:` boundary against `now` (d/m/y units). */
function relativeAgeBoundary(age: RelativeAge, now: number): number {
  const unitSeconds =
    age.unit === "d" ? 86_400 : age.unit === "m" ? 30 * 86_400 : 365 * 86_400
  return now - age.count * unitSeconds
}

/** Exact RFC 5322 Message-ID match, tolerating angle brackets either side. */
function messageIdMatches(
  header: string | null | undefined,
  expected: string
): boolean {
  if (!header) return false
  const normalize = (value: string): string =>
    value.trim().replace(/^<+/, "").replace(/>+$/, "").toLowerCase()
  return normalize(header) === normalize(expected)
}

/** Every larger: threshold exceeded and every smaller: threshold held by
 * the ONE message; a null estimate satisfies neither operator. */
function sizeWithinBounds(
  sizeEstimate: number | null,
  larger: readonly number[],
  smaller: readonly number[]
): boolean {
  if (sizeEstimate === null) return larger.length === 0 && smaller.length === 0
  return (
    larger.every((threshold) => sizeEstimate > threshold) &&
    smaller.every((threshold) => sizeEstimate < threshold)
  )
}

/** before: holds exclusively, after: inclusively (the UTC-midnight
 * convention the parser anchors to). */
function dateWithinBounds(
  date: number,
  before: readonly number[],
  after: readonly number[]
): boolean {
  return (
    before.every((boundary) => date < boundary) &&
    after.every((boundary) => date >= boundary)
  )
}
