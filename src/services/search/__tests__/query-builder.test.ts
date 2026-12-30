import { describe, expect, it } from "vitest"

import type { ThreadSortOption } from "../../db/thread-sort"
import { accentGlob } from "../fts"
import { parseSearchQuery } from "../parser"
import { buildThreadSearchSql } from "../query-builder"

/** Collapse whitespace so assertions stay readable. */
function build(input: string, accountId = "acc-1", limit?: number) {
  const { sql, params } = buildThreadSearchSql(
    accountId,
    parseSearchQuery(input),
    limit === undefined ? undefined : { limit }
  )
  return { sql: sql.replace(/\s+/g, " ").trim(), params }
}

describe("buildThreadSearchSql", () => {
  it("always scopes to the account and excludes trash and spam", () => {
    const { sql, params } = build("pizzazz")
    expect(sql).toContain("threads.account_id = $1")
    expect(sql).toContain("threads.is_trashed = 0")
    expect(sql).toContain("threads.is_spam = 0")
    // pinned-first leads every sort; muted/done mail stays searchable
    expect(sql).toContain(
      "ORDER BY (threads.pinned_at IS NOT NULL) DESC, threads.last_message_at DESC"
    )
    expect(sql).not.toContain("muted_at")
    expect(sql).not.toContain("done_at")
    expect(sql).not.toContain("LIMIT")
    expect(params).toEqual(["acc-1", '"pizzazz"'])
  })

  it("is deterministic for identical input", () => {
    expect(build("from:a label:b xyz")).toEqual(build("from:a label:b xyz"))
  })

  it("builds a from: EXISTS matching address OR name, raw LIKE + accent GLOB", () => {
    const { sql, params } = build("from:alice")
    // each column matches the raw value (COLLATE NOCASE LIKE — unchanged)
    // OR its accent-bridged GLOB (task 2.2: the folded value's bracket
    // classes meet "Alice", "Alison"... every spelling that folds back)
    expect(sql).toContain(
      "(m.from_address COLLATE NOCASE LIKE $2 ESCAPE '\\' " +
        "OR m.from_address GLOB $3) " +
        "OR (m.from_name COLLATE NOCASE LIKE $4 ESCAPE '\\' " +
        "OR m.from_name GLOB $5)"
    )
    expect(params).toEqual([
      "acc-1",
      "%alice%",
      accentGlob("alice"),
      "%alice%",
      accentGlob("alice"),
    ])
  })

  it("builds a to: EXISTS over to_json, cc_json and bcc_json", () => {
    const { sql, params } = build("to:bob@corp.example")
    expect(sql).toContain("m.to_json COLLATE NOCASE LIKE $2")
    expect(sql).toContain("m.cc_json COLLATE NOCASE LIKE $4")
    expect(sql).toContain("m.bcc_json COLLATE NOCASE LIKE $6")
    // each column binds the raw LIKE + the accent GLOB (folded operators)
    expect(params).toEqual([
      "acc-1",
      "%bob@corp.example%",
      accentGlob("bob@corp.example"),
      "%bob@corp.example%",
      accentGlob("bob@corp.example"),
      "%bob@corp.example%",
      accentGlob("bob@corp.example"),
    ])
  })

  it("builds a subject: EXISTS over messages.subject", () => {
    const { sql, params } = build("subject:report")
    expect(sql).toContain("m.subject COLLATE NOCASE LIKE $2")
    expect(sql).toContain("m.subject GLOB $3")
    expect(params).toEqual(["acc-1", "%report%", accentGlob("report")])
  })

  it("keeps operator values with GLOB metacharacters on the LIKE path", () => {
    // accentGlob refuses * ? [ ] ^ — the comparison degrades to the raw
    // escaped LIKE alone (unchanged pre-folding behavior)
    const { sql, params } = build('from:"a*b"')
    expect(sql).toContain("m.from_address COLLATE NOCASE LIKE $2")
    expect(sql).not.toContain("m.from_address GLOB")
    expect(params).toEqual(["acc-1", "%a*b%", "%a*b%"])
  })

  it("builds flag operators over the thread cache columns", () => {
    expect(build("has:attachment").sql).toContain("threads.has_attachments = 1")
    expect(build("is:unread").sql).toContain("threads.unread_count > 0")
    expect(build("is:starred").sql).toContain("threads.is_starred = 1")
    // flags bind no parameters
    expect(build("has:attachment is:unread is:starred").params).toEqual([
      "acc-1",
    ])
  })

  it("builds a label: EXISTS with exact and /segment-suffix matching", () => {
    const { sql, params } = build("label:receipts")
    expect(sql).toContain(
      "JOIN labels l ON l.id = tl.label_id WHERE tl.thread_id = threads.id"
    )
    expect(sql).toContain("tl.account_id = threads.account_id")
    expect(sql).toContain("l.name = $2 COLLATE NOCASE")
    expect(sql).toContain("OR l.name COLLATE NOCASE LIKE $3 ESCAPE '\\'")
    expect(params).toEqual(["acc-1", "receipts", "%/receipts"])
  })

  it("escapes LIKE wildcards in operator values", () => {
    // % and _ are not GLOB metacharacters — the bridge still runs; its
    // pattern treats them literally
    expect(build("from:100%_done").params).toEqual([
      "acc-1",
      "%100\\%\\_done%",
      accentGlob("100%_done"),
      "%100\\%\\_done%",
      accentGlob("100%_done"),
    ])
  })

  it("routes free text of 3+ chars through one FTS MATCH", () => {
    const { sql, params } = build("planning roadmap")
    expect(sql).toContain("JOIN messages_fts ON messages_fts.rowid = m.rowid")
    expect(sql).toContain("messages_fts MATCH $2")
    // terms joined as quoted FTS5 strings (implicit AND)
    expect(params).toEqual(["acc-1", '"planning" "roadmap"'])
  })

  it("falls back to a sub-trigram GLOB scan for terms shorter than 3 chars", () => {
    const { sql, params } = build("zz qq")
    expect(sql).not.toContain("MATCH")
    for (const column of [
      "m.subject",
      "m.from_name",
      "m.from_address",
      "m.to_json",
      "m.body_text",
      "m.snippet",
    ]) {
      expect(sql).toContain(`${column} GLOB`)
    }
    // the accent-bridged pattern of each term, bound once per column
    expect(params).toEqual([
      "acc-1",
      ...Array.from({ length: 6 }, () => accentGlob("zz")),
      ...Array.from({ length: 6 }, () => accentGlob("qq")),
    ])
  })

  it("falls back to a plain LIKE for terms with GLOB metacharacters", () => {
    const { sql, params } = build("a*")
    expect(sql).not.toContain(" GLOB ")
    expect(sql).toContain("LIKE")
    expect(params).toEqual([
      "acc-1",
      ...Array.from({ length: 6 }, () => "%a*%"),
    ])
  })

  it("binds the spec's combined-operators scenario in operator order", () => {
    const { sql, params } = build("from:alice has:attachment is:unread")
    expect(sql).toContain("threads.has_attachments = 1")
    expect(sql).toContain("threads.unread_count > 0")
    // account, then the from: LIKE + GLOB pairs per column — nothing else
    expect(params).toEqual([
      "acc-1",
      "%alice%",
      accentGlob("alice"),
      "%alice%",
      accentGlob("alice"),
    ])
  })

  it("builds negated operators as NOT over the same folded EXISTS shapes", () => {
    const { sql, params } = build("-from:spammer -subject:win")
    expect(sql).toContain(
      "NOT EXISTS ( SELECT 1 FROM messages m WHERE m.thread_id = threads.id " +
        "AND ((m.from_address COLLATE NOCASE LIKE $2 ESCAPE '\\' " +
        "OR m.from_address GLOB $3) " +
        "OR (m.from_name COLLATE NOCASE LIKE $4 ESCAPE '\\' " +
        "OR m.from_name GLOB $5))"
    )
    expect(sql).toContain(
      "NOT EXISTS ( SELECT 1 FROM messages m WHERE m.thread_id = threads.id " +
        "AND (m.subject COLLATE NOCASE LIKE $6 ESCAPE '\\' " +
        "OR m.subject GLOB $7)"
    )
    // the negated values fold identically — the exclusion cannot be dodged
    // by an accented spelling
    expect(params).toEqual([
      "acc-1",
      "%spammer%",
      accentGlob("spammer"),
      "%spammer%",
      accentGlob("spammer"),
      "%win%",
      accentGlob("win"),
    ])
  })

  it("builds negated flags as the cache column at 0", () => {
    const { sql, params } = build("-has:attachment -is:unread -is:starred")
    expect(sql).toContain("threads.has_attachments = 0")
    expect(sql).toContain("threads.unread_count = 0")
    expect(sql).toContain("threads.is_starred = 0")
    expect(params).toEqual(["acc-1"])
  })

  it("builds a negated label as NOT EXISTS over the same join", () => {
    const { sql, params } = build("-label:receipts")
    expect(sql).toContain(
      "NOT EXISTS ( SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id"
    )
    expect(params).toEqual(["acc-1", "receipts", "%/receipts"])
  })

  it("gives each negated free-text term its own NOT EXISTS", () => {
    const { sql, params } = build("-zz -planning")
    expect(sql.split("NOT EXISTS").length - 1).toBe(2)
    // long negated terms go through FTS, short ones through the accent
    // GLOB; the GLOB binds six column params before the FTS term
    expect(sql).toContain("MATCH $8")
    expect(params).toEqual([
      "acc-1",
      ...Array.from({ length: 6 }, () => accentGlob("zz")),
      '"planning"',
    ])
  })

  it("never leaks negated terms into the positive FTS MATCH", () => {
    const { sql } = build("planning -noise")
    expect(sql).toContain("MATCH $2")
    expect(sql).not.toContain('"planning" "-noise"')
    expect(sql).not.toContain('"planning" "noise"')
  })

  it("builds size predicates over messages.size_estimate", () => {
    const { sql, params } = build("larger:10m smaller:500k")
    expect(sql).toContain(
      "EXISTS ( SELECT 1 FROM messages m WHERE m.thread_id = threads.id " +
        "AND m.size_estimate > $2"
    )
    expect(sql).toContain("AND m.size_estimate < $3")
    expect(params).toEqual(["acc-1", 10 * 1024 * 1024, 500 * 1024])
  })

  it("builds date predicates over messages.date, before exclusive", () => {
    const { sql, params } = build("before:2026-01-01 after:2025/06/15")
    expect(sql).toContain("AND m.date < $2")
    expect(sql).toContain("AND m.date >= $3")
    expect(params).toEqual([
      "acc-1",
      Date.UTC(2026, 0, 1) / 1000,
      Date.UTC(2025, 5, 15) / 1000,
    ])
  })

  it("builds negated size and date bounds as NOT EXISTS mirrors", () => {
    const { sql, params } = build(
      "-larger:10m -smaller:500k -before:2026-01-01 -after:2025/06/15"
    )
    expect(sql.split("NOT EXISTS").length - 1).toBe(4)
    expect(sql).toContain(
      "NOT EXISTS ( SELECT 1 FROM messages m WHERE m.thread_id = threads.id " +
        "AND m.size_estimate > $2"
    )
    expect(sql).toContain("AND m.size_estimate < $3")
    expect(sql).toContain("AND m.date < $4")
    expect(sql).toContain("AND m.date >= $5")
    expect(params).toEqual([
      "acc-1",
      10 * 1024 * 1024,
      500 * 1024,
      Date.UTC(2026, 0, 1) / 1000,
      Date.UTC(2025, 5, 15) / 1000,
    ])
  })

  it("builds a negation-only query against every in-scope thread", () => {
    const { sql, params } = build("-from:newsletter@x.com")
    expect(sql).toContain("NOT EXISTS")
    // only the account scope and the one negated predicate bind params
    expect(params).toEqual([
      "acc-1",
      "%newsletter@x.com%",
      accentGlob("newsletter@x.com"),
      "%newsletter@x.com%",
      accentGlob("newsletter@x.com"),
    ])
  })

  it("binds the spec's label scenario in operator order", () => {
    const { sql, params } = build("label:receipts invoice")
    expect(sql).toContain("l.name = $2 COLLATE NOCASE")
    expect(sql).toContain("messages_fts MATCH $4")
    expect(params).toEqual(["acc-1", "receipts", "%/receipts", '"invoice"'])
  })

  it("appends parameters in ascending occurrence order", () => {
    const { sql, params } = build(
      "from:a to:b subject:c has:attachment is:unread label:d " +
        "longenough zq",
      "acc-9",
      25
    )
    // every $N in the SQL, in textual order, must be 1..N exactly
    const placeholders = [...sql.matchAll(/\$(\d+)/g)].map((match) =>
      Number(match[1])
    )
    expect(placeholders).toEqual(
      Array.from({ length: params.length }, (_, index) => index + 1)
    )
    expect(params).toEqual([
      "acc-9", // account
      "%a%",
      accentGlob("a"),
      "%a%",
      accentGlob("a"), // from: address, name — LIKE + GLOB each
      "%b%",
      accentGlob("b"),
      "%b%",
      accentGlob("b"),
      "%b%",
      accentGlob("b"), // to: to/cc/bcc json
      "%c%",
      accentGlob("c"), // subject:
      "d",
      "%/d", // label: exact, suffix (exact match — no folding)
      '"longenough"', // free text ≥3 chars
      // free text <3 chars: the accent-class GLOB of "zq", six columns
      ...Array.from({ length: 6 }, () => accentGlob("zq")),
      25, // limit
    ])
    expect(sql).toContain("LIMIT $" + params.length)
  })

  it("treats double quotes in the query as grouping syntax, not literals", () => {
    // the parser strips quotes from token values, so nothing FTS5-unsafe
    // reaches the MATCH string; toFtsMatch still doubles stray quotes as a
    // safety net (fts.ts unit semantics, exercised via the old db tests)
    expect(build('pizzazz"bar').params).toEqual(["acc-1", '"pizzazzbar"'])
  })

  it("returns the bare mailbox query for an empty parsed query", () => {
    // searchThreadsQuery short-circuits this case; the builder stays total
    const { sql, params } = build("")
    expect(sql).toContain("threads.account_id = $1")
    expect(sql).toContain("threads.is_trashed = 0")
    expect(params).toEqual(["acc-1"])
  })
})

describe("buildThreadSearchSql sort option (task 4.1)", () => {
  /** Same as build(), but with an explicit sort option. */
  function buildSorted(input: string, sort: ThreadSortOption) {
    const { sql, params } = buildThreadSearchSql(
      "acc-1",
      parseSearchQuery(input),
      { sort }
    )
    return { sql: sql.replace(/\s+/g, " ").trim(), params }
  }

  it("defaults to the date-desc order with the id tiebreaker", () => {
    const { sql } = build("pizzazz")
    expect(sql).toContain(
      "ORDER BY (threads.pinned_at IS NOT NULL) DESC, " +
        "threads.last_message_at DESC, threads.id ASC"
    )
  })

  it("maps each option to its fixed fragment after the pinned-first lead", () => {
    expect(buildSorted("pizzazz", "date_asc").sql).toContain(
      "ORDER BY (threads.pinned_at IS NOT NULL) DESC, " +
        "threads.last_message_at ASC, threads.id ASC"
    )
    expect(buildSorted("pizzazz", "sender").sql).toContain(
      "ORDER BY (threads.pinned_at IS NOT NULL) DESC, " +
        // threadSortOrderClause guards the extracts with json_valid: a bare
        // json_extract raises "malformed JSON" on a corrupt participants
        // cache row and would fail the whole query; valid rows keep the
        // COALESCE/NULLIF semantics (thread-sort.ts SENDER_TERM).
        "CASE WHEN threads.participants IS NOT NULL AND " +
        "json_valid(threads.participants) THEN " +
        "COALESCE(NULLIF(json_extract(threads.participants, '$[0].name'), ''), " +
        "json_extract(threads.participants, '$[0].email')) END " +
        "COLLATE NOCASE ASC NULLS LAST, " +
        "threads.last_message_at DESC, threads.id ASC"
    )
    expect(buildSorted("pizzazz", "subject").sql).toContain(
      "ORDER BY (threads.pinned_at IS NOT NULL) DESC, " +
        "threads.subject COLLATE NOCASE ASC NULLS LAST, " +
        "threads.last_message_at DESC, threads.id ASC"
    )
    expect(buildSorted("pizzazz", "unread_first").sql).toContain(
      "ORDER BY (threads.pinned_at IS NOT NULL) DESC, " +
        "(threads.unread_count > 0) DESC, threads.last_message_at DESC, threads.id ASC"
    )
  })

  it("search keeps the plain last_message_at date term (no delivered_at COALESCE)", () => {
    const { sql } = buildSorted("pizzazz", "date_desc")
    expect(sql).not.toContain("delivered_at")
  })

  it("the sort adds no bound parameters", () => {
    expect(buildSorted("pizzazz", "sender").params).toEqual(
      build("pizzazz").params
    )
  })
})

describe("buildThreadSearchSql account sets (task 9.1)", () => {
  /** Same as build(), but over an account-id set. */
  function buildFor(accountIds: string[], input: string, limit?: number) {
    const { sql, params } = buildThreadSearchSql(
      accountIds,
      parseSearchQuery(input),
      limit === undefined ? undefined : { limit }
    )
    return { sql: sql.replace(/\s+/g, " ").trim(), params }
  }

  it("renders an IN clause over the account set instead of = $1", () => {
    const { sql, params } = buildFor(["acc-1", "acc-2"], "from:alice")
    expect(sql).toContain("threads.account_id IN ($1, $2)")
    expect(sql).not.toContain("threads.account_id = $1")
    // ids bound first, then the operator patterns — unchanged order
    expect(params).toEqual([
      "acc-1",
      "acc-2",
      "%alice%",
      accentGlob("alice"),
      "%alice%",
      accentGlob("alice"),
    ])
  })

  it("keeps trash/spam exclusions and the pinned-first sort for sets", () => {
    const { sql } = buildFor(["acc-1", "acc-2"], "pizzazz")
    expect(sql).toContain("threads.is_trashed = 0")
    expect(sql).toContain("threads.is_spam = 0")
    expect(sql).toContain(
      "ORDER BY (threads.pinned_at IS NOT NULL) DESC, threads.last_message_at DESC, threads.id ASC"
    )
  })

  it("numbers every placeholder ascending across set + operators + limit", () => {
    const { sql, params } = buildFor(
      ["acc-3", "acc-1", "acc-2"],
      "from:a label:d longenough",
      25
    )
    const placeholders = [...sql.matchAll(/\$(\d+)/g)].map((match) =>
      Number(match[1])
    )
    expect(placeholders).toEqual(
      Array.from({ length: params.length }, (_, index) => index + 1)
    )
    expect(params).toEqual([
      "acc-3",
      "acc-1",
      "acc-2", // the account set
      "%a%",
      accentGlob("a"),
      "%a%",
      accentGlob("a"), // from:
      "d",
      "%/d", // label:
      '"longenough"', // free text
      25, // limit — one bound, applied after the merged ordering
    ])
    expect(sql).toContain("LIMIT $" + params.length)
  })

  it("renders a no-match predicate for an empty account set", () => {
    const { sql, params } = buildFor([], "from:alice")
    expect(sql).toContain("WHERE 1 = 0 AND")
    expect(sql).not.toContain("account_id IN")
    expect(params).toEqual([
      "%alice%",
      accentGlob("alice"),
      "%alice%",
      accentGlob("alice"),
    ])
  })

  it("is the byte-identical single-account shape for a one-element set", () => {
    const setSql = buildFor(["acc-1"], "pizzazz").sql
    const singleSql = build("pizzazz").sql
    expect(setSql).toBe(singleSql.replace("= $1", "IN ($1)"))
  })
})

describe("buildThreadSearchSql countOnly option (task 11.4)", () => {
  /** Same as build(), but with the count-only projection. */
  function buildCount(input: string, accountId = "acc-1") {
    const { sql, params } = buildThreadSearchSql(
      accountId,
      parseSearchQuery(input),
      { countOnly: true }
    )
    return { sql: sql.replace(/\s+/g, " ").trim(), params }
  }

  it("swaps the select list for COUNT(*) and drops ORDER BY and LIMIT", () => {
    const { sql, params } = buildCount("from:alice pizzazz")
    expect(sql).toContain("SELECT COUNT(*) AS count FROM threads")
    expect(sql).not.toContain("threads.*")
    expect(sql).not.toContain("ORDER BY")
    expect(sql).not.toContain("LIMIT")
    // the WHERE keeps every predicate…
    expect(sql).toContain("threads.account_id = $1")
    expect(sql).toContain("threads.is_trashed = 0")
    expect(sql).toContain("threads.is_spam = 0")
    expect(sql).toContain("m.from_address COLLATE NOCASE LIKE $2")
    expect(sql).toContain("messages_fts MATCH $6")
    // …with the identical parameter list as the plain build.
    expect(params).toEqual(build("from:alice pizzazz").params)
  })

  it("ignores the limit option while counting (the count is the total)", () => {
    const { sql, params } = buildThreadSearchSql(
      "acc-1",
      parseSearchQuery("pizzazz"),
      { countOnly: true, limit: 25 }
    )
    expect(sql).not.toContain("LIMIT")
    expect(params).toEqual(["acc-1", '"pizzazz"'])
  })

  it("counts exactly the rows the plain query returns (real executor)", async () => {
    const { createTestExecutor } =
      await import("../../db/__tests__/test-executor")
    const { createAccount, createThread, createMessage } =
      await import("../../db/__tests__/fixtures")
    const executor = createTestExecutor()
    try {
      const accountId = await createAccount(executor, "gmail")
      for (const subject of [
        "Roadmap draft",
        "Roadmap follow-up",
        "Roadmap notes",
        "Lunch",
      ]) {
        const threadId = await createThread(executor, accountId, { subject })
        await createMessage(executor, {
          threadId,
          accountId,
          date: 1000,
          subject,
          snippet: subject,
          fromAddress: "boss@work.com",
        })
      }
      const parsed = parseSearchQuery("roadmap")
      const page = buildThreadSearchSql(accountId, parsed, { limit: 2 })
      const counted = buildThreadSearchSql(accountId, parsed, {
        countOnly: true,
      })
      // The page query is capped at 2 rows, but the count reports the
      // TOTAL (3) — no LIMIT may leak into the count build.
      expect((await executor.select(page.sql, page.params)).length).toBe(2)
      const rows = await executor.select<{ count: number }>(
        counted.sql,
        counted.params
      )
      expect(rows[0]?.count).toBe(3)
    } finally {
      executor.close()
    }
  })
})

describe("buildThreadSearchSql folding + OR mode (task 1.3)", () => {
  /** Build with explicit options, whitespace-collapsed like build(). */
  function buildWithOptions(
    input: string,
    options?: Parameters<typeof buildThreadSearchSql>[2]
  ) {
    const { sql, params } = buildThreadSearchSql(
      "acc-1",
      parseSearchQuery(input),
      options
    )
    return { sql: sql.replace(/\s+/g, " ").trim(), params }
  }

  it("folds free-text terms before the trigram MATCH string", () => {
    const { params } = buildWithOptions("Bé Dọn")
    // both terms fold to base letters; "Be" (2 chars folded) drops to the
    // accent GLOB scan, "Don" (3 chars folded) rides the index
    expect(params).toContain('"Don"')
    expect(params).toContain(accentGlob("be"))
  })

  it("keeps a term that only sheds marks at FTS length on the FTS path", () => {
    const { params } = buildWithOptions("café")
    // "café" folds to "cafe" (4 chars) — still FTS
    expect(params).toContain('"cafe"')
  })

  it("folds negated free-text terms too", () => {
    const { params } = buildWithOptions("roadmap -drafté")
    expect(params).toContain('"drafte"')
  })

  it("joins positive term conditions with AND by default", () => {
    const { sql, params } = buildWithOptions("alpha beta")
    expect(params).toContain('"alpha" "beta"')
    expect(sql).not.toContain(" OR ")
  })

  it("joins positive term conditions with OR when relaxed is true", () => {
    const { sql, params } = buildWithOptions("alpha beta", {
      relaxed: true,
    })
    expect(params).toContain('"alpha" OR "beta"')
    // the score's per-term rebinds follow the WHERE's combined MATCH
    expect(params).toEqual([
      "acc-1",
      '"alpha" OR "beta"',
      '"alpha"',
      '"beta"',
    ])
    // the OR lives in the bound MATCH string; the SQL shape is unchanged
    expect(sql).toContain("messages_fts MATCH $2")
  })

  it("relaxed mode mixes long and short terms with OR between their conditions", () => {
    const { sql, params } = buildWithOptions("alpha zz", {
      relaxed: true,
    })
    // "alpha" → FTS branch; "zz" → accent-GLOB branch; the two branches
    // OR up inside the one EXISTS
    expect(params[1]).toBe('"alpha"')
    expect(sql).toContain("m.body_text GLOB")
    const existsInner = sql.slice(sql.indexOf("EXISTS"))
    expect(existsInner).toMatch(/\) OR \(/)
    // account + FTS + 6 GLOB binds + the score's per-term rebinds
    // (the FTS term once more, the GLOB term over six columns)
    expect(params.length).toBe(8 + 7)
  })

  it("relaxed mode never loosens negated terms — they keep their own NOT EXISTS", () => {
    const { sql, params } = buildWithOptions("alpha -beta", {
      relaxed: true,
    })
    expect(params[1]).toBe('"alpha"')
    expect(sql).toContain("NOT EXISTS")
    // the negated term is excluded from the positive MATCH string
    expect(params).not.toContain('"alpha" OR "beta"')
  })

  it("relaxed mode leads ORDER BY with the matched-term-count score", () => {
    const { sql, params } = buildWithOptions("alpha beta", { relaxed: true })
    // one thread-level EXISTS per positive term, summed, leading the
    // sort; the default sort's recency follows with its pinned/id tail
    expect(sql).toContain(
      "ORDER BY (EXISTS ( SELECT 1 FROM messages m " +
        "WHERE m.thread_id = threads.id AND m.rowid IN ( " +
        "SELECT rowid FROM messages_fts WHERE messages_fts MATCH $3 ) )"
    )
    expect(sql).toContain(
      ") DESC, (threads.pinned_at IS NOT NULL) DESC, " +
        "threads.last_message_at DESC, threads.id ASC"
    )
    // the score re-binds each term once — params ascend by occurrence
    expect(params).toEqual([
      "acc-1",
      '"alpha" OR "beta"', // the WHERE's combined MATCH
      '"alpha"', // score term 1
      '"beta"', // score term 2
    ])
  })

  it("relaxed mode with a single term adds no score (constant ranking)", () => {
    const { sql, params } = buildWithOptions("alpha", { relaxed: true })
    expect(sql).toContain("ORDER BY (threads.pinned_at IS NOT NULL) DESC")
    expect(params).toEqual(["acc-1", '"alpha"'])
  })

  it("strict mode (default) never widens — no OR, no score", () => {
    const { sql, params } = buildWithOptions("alpha beta")
    expect(params).toContain('"alpha" "beta"')
    expect(sql).not.toContain(" OR ")
    expect(sql).toContain("ORDER BY (threads.pinned_at IS NOT NULL) DESC")
  })

  it("relaxed mode ignores the score for countOnly (params stay identical)", () => {
    const counted = buildThreadSearchSql(
      "acc-1",
      parseSearchQuery("alpha beta"),
      { relaxed: true, countOnly: true }
    )
    expect(counted.sql).toContain("SELECT COUNT(*) AS count FROM threads")
    expect(counted.sql).not.toContain("ORDER BY")
    expect(counted.params).toEqual(["acc-1", '"alpha" OR "beta"'])
  })
})

describe("parity round 4 search operators", () => {
  it("builds filename: over the attachments table with folded matching", () => {
    const { sql, params } = build("filename:report")
    expect(sql).toContain("JOIN attachments a ON a.message_id = m.id")
    expect(sql).toContain("a.filename COLLATE NOCASE LIKE $2")
    expect(params).toEqual(["acc-1", "%report%", accentGlob("report")])

    const negated = build("-filename:report")
    expect(negated.sql).toContain("NOT EXISTS ( SELECT 1 FROM messages m JOIN attachments a")
    expect(negated.params).toEqual(["acc-1", "%report%", accentGlob("report")])
  })

  it("builds in: scopes as a union over special-use labels and lifts hidden mail for anywhere", () => {
    const inbox = build("in:inbox")
    expect(inbox.sql).toContain("l.special_use = $2")
    expect(inbox.sql).toContain("threads.is_trashed = 0")
    expect(inbox.sql).toContain("threads.is_spam = 0")
    expect(inbox.params).toEqual(["acc-1", "inbox"])

    const union = build("in:inbox in:sent")
    expect(union.sql).toContain("l.special_use = $2")
    expect(union.sql).toContain("l.special_use = $3")
    expect(union.sql).toContain(") OR (")
    expect(union.params).toEqual(["acc-1", "inbox", "sent"])

    const anywhere = build("in:anywhere")
    expect(anywhere.sql).not.toContain("threads.is_trashed = 0")
    expect(anywhere.sql).not.toContain("threads.is_spam = 0")
    expect(anywhere.params).toEqual(["acc-1"])

    const trash = build("in:trash")
    expect(trash.sql).not.toContain("threads.is_trashed = 0")
    expect(trash.sql).toContain("threads.is_trashed = 1")

    const custom = build("in:receipts")
    expect(custom.sql).toContain("l.name = $2 COLLATE NOCASE")
    expect(custom.params).toEqual(["acc-1", "receipts", "%/receipts"])

    const negated = build("-in:trash")
    expect(negated.sql).toContain("NOT (threads.is_trashed = 1)")
    expect(negated.sql).toContain("threads.is_trashed = 0")
  })

  it("resolves newer_than:/older_than: against the supplied clock", () => {
    const now = 1_000_000_000
    const { sql, params } = buildThreadSearchSql(
      "acc-1",
      parseSearchQuery("newer_than:7d older_than:2m -newer_than:1y -older_than:3d"),
      { now }
    )
    const compact = sql.replace(/\s+/g, " ").trim()
    expect(compact).toContain("WHERE m.thread_id = threads.id AND m.date >= $2")
    expect(compact).toContain("WHERE m.thread_id = threads.id AND m.date < $3")
    expect(compact).toContain("NOT EXISTS ( SELECT 1 FROM messages m WHERE m.thread_id = threads.id AND m.date >= $4")
    expect(compact).toContain("NOT EXISTS ( SELECT 1 FROM messages m WHERE m.thread_id = threads.id AND m.date < $5")
    expect(params).toEqual([
      "acc-1",
      now - 7 * 86_400,
      now - 2 * 30 * 86_400,
      now - 365 * 86_400,
      now - 3 * 86_400,
    ])
  })

  it("builds rfc822msgid: as an exact case-insensitive match with or without brackets", () => {
    const { sql, params } = build("rfc822msgid:<ABC@Example.com>")
    expect(sql).toContain(
      "m.message_id_header COLLATE NOCASE IN ($2, $3)"
    )
    expect(params).toEqual(["acc-1", "ABC@Example.com", "<ABC@Example.com>"])

    const negated = build("-rfc822msgid:abc@example.com")
    expect(negated.sql).toContain("NOT EXISTS ( SELECT 1 FROM messages m WHERE m.thread_id = threads.id AND m.message_id_header")
  })
})
