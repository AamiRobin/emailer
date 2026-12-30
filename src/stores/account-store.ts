import { create } from "zustand"

import { accountHue } from "@/components/email/account-hue"
import {
  listAccountColorSources,
  type AccountColorSource,
} from "@/services/db/account-profiles"
import {
  parseAccountAddressList,
  UNREAD_BADGE_THREAD_EXCLUSION,
} from "@/services/db/accounts"
import type { EmailAddress } from "@/services/email/types"
import type { SqlExecutor } from "@/services/db/executor"
import { getExecutor } from "@/services/db/executor"
import {
  parseHistoryWindow,
  type HistoryWindowSetting,
} from "@/services/sync/history-window"
import { useUiStore } from "@/stores/ui-store"

/**
 * Account store — the sidebar account switcher's source of truth.
 *
 * Loads the accounts plus per-account unread counts from the local SQLite
 * database, restores the last active account on launch, and switches
 * accounts purely in memory: setActive only changes store state (mailbox
 * panes read activeAccountId), so switching never waits on the network.
 *
 * Unread counts are the number of unread messages in the account
 * (`COUNT(messages) WHERE is_read = 0`, summed across the whole account —
 * the plain per-account total the accounts spec's "unread badge per
 * account" scenario needs), minus unread messages in snoozed or muted
 * threads (UNREAD_BY_ACCOUNT_SQL below — the OS badge's exclusion).
 * They are a cached aggregate: refreshUnreadCounts()
 * re-runs the GROUP BY query; sync/mark-read/account flows call it (or
 * reload()) after they change messages.
 *
 * The active selection persists through the `accounts.is_active` flag
 * ("last active account"): setActive clears it on every row and sets it on
 * the chosen one; init restores it (is_active row → first active-status
 * account → none). Deliberately not localStorage — SQLite is the single
 * source of truth, so the selection survives restarts with the mail data.
 *
 * Queries go through an injectable SqlExecutor that defaults to
 * getExecutor(); tests pass a node:sqlite executor via
 * setAccountStoreExecutor() (tauri-plugin-sql cannot run under vitest).
 * These are the minimal queries the switcher needs — the shared accounts
 * query module (src/services/db/accounts.ts) lands with task 5.3.
 *
 * Profile colors (parity-round-2 task 4.4, design D10): the store also
 * resolves each account's effective color — the per-account override,
 * else the profile's color, else the account's generated hue — into the
 * `effectiveColors` map at load time and exposes effectiveColor() for
 * consumers (the thread-list markers). refreshProfileColors() re-resolves
 * after a profiles edit without a full account reload; profiles CRUD
 * never touches accounts themselves, so a color-only refresh suffices.
 */

export type AccountType = "gmail" | "imap" | "microsoft"
export type AccountStatus = "active" | "auth-error"

export interface AccountInfo {
  id: string
  type: AccountType
  email: string
  displayName: string | null
  status: AccountStatus
  /** Unread messages in the account (messages.is_read = 0). */
  unreadCount: number
  /** Unix epoch seconds of the last completed sync, if ever synced. */
  lastSyncAt?: number | null
  /**
   * First-sync download boundary (parity-round-3 task 3.1, design D6):
   * the stored history-window grammar, null = all history. Surfaced for
   * the settings Accounts editor; the sync drivers read the row directly.
   * Optional: accounts predating the setting have no value to surface.
   */
  historyWindow?: HistoryWindowSetting
  /**
   * Meeting-reminder lead in minutes (parity-round-3 task 8.5, design D5):
   * null = reminders off. Surfaced for the settings Accounts editor; the
   * reminder scheduler reads the row directly.
   */
  reminderLeadMinutes?: number | null
  /** Scheduled sync cadence in minutes (0 = manual only). */
  syncIntervalMinutes?: number
  /** IMAP IDLE instant updates opt-in. */
  instantUpdates?: boolean
  /** Automatic Cc/Bcc defaults applied to fresh composer drafts. */
  autoCc?: EmailAddress[]
  autoBcc?: EmailAddress[]
}

interface AccountState {
  accounts: AccountInfo[]
  activeAccountId: string | null
  /**
   * Effective color (CSS color string) per account id — the resolution of
   * the override → profile-color → generated-hue chain, precomputed at
   * load so consumers read a plain map. Rebuilt by reload() and
   * refreshProfileColors().
   */
  effectiveColors: Record<string, string>
  /** True once init() (or reload()) has loaded accounts from the database. */
  loaded: boolean
  /** Idempotent single-flight load for app startup; later calls are no-ops. */
  init(): Promise<void>
  /** Force a fresh load (re-applies the restore semantics of init). */
  reload(): Promise<void>
  /** Instant local switch + is_active persistence. No network. */
  setActive(id: string): Promise<void>
  /** Re-run the unread aggregate into the current account list. */
  refreshUnreadCounts(): Promise<void>
  /**
   * Re-resolve the effective-color map after a profiles edit (assignment,
   * override, profile create/rename/re-color/delete) without reloading
   * the accounts themselves — profiles never change account rows.
   */
  refreshProfileColors(): Promise<void>
  /** The account's effective color, or null when the id is unknown. */
  effectiveColor(accountId: string): string | null
}

interface AccountRow {
  id: string
  type: string
  email: string
  display_name: string | null
  status: string
  last_sync_at: number | null
  history_window: string | null
  reminder_lead_minutes: number | null
  sync_interval_minutes: number
  instant_updates: number
  auto_cc_json: string | null
  auto_bcc_json: string | null
  is_active: number
}

function toAccountInfo(row: AccountRow, unreadCount: number): AccountInfo {
  const autoCc = parseAccountAddressList(row.auto_cc_json)
  const autoBcc = parseAccountAddressList(row.auto_bcc_json)
  return {
    id: row.id,
    type:
      row.type === "imap"
        ? "imap"
        : row.type === "microsoft"
          ? "microsoft"
          : "gmail",
    email: row.email,
    displayName: row.display_name,
    status: row.status === "auth-error" ? "auth-error" : "active",
    unreadCount,
    lastSyncAt: row.last_sync_at,
    historyWindow: parseHistoryWindow(row.history_window),
    reminderLeadMinutes: row.reminder_lead_minutes,
    syncIntervalMinutes: row.sync_interval_minutes,
    instantUpdates: row.instant_updates !== 0,
    ...(autoCc.length > 0 ? { autoCc } : {}),
    ...(autoBcc.length > 0 ? { autoBcc } : {}),
  }
}

/**
 * The effective-color chain (accounts spec "Account profiles and colors"):
 * the per-account override wins, else the profile's color, else the
 * account's individual/generated color — the same deterministic djb2 hue
 * the account badges derive (account-hue.ts), so an unprofiled account's
 * marker agrees with its unified-inbox badge.
 */
export function resolveEffectiveColor(
  accountId: string,
  source: Pick<AccountColorSource, "profile_color" | "color_override">
): string {
  return (
    source.color_override ??
    source.profile_color ??
    `hsl(${accountHue(accountId)} 55% 50%)`
  )
}

function buildEffectiveColors(
  sources: AccountColorSource[]
): Record<string, string> {
  const colors: Record<string, string> = {}
  for (const source of sources) {
    colors[source.account_id] = resolveEffectiveColor(source.account_id, source)
  }
  return colors
}

/**
 * The one per-account unread aggregate, shared by loadAccounts() and
 * refreshUnreadCounts() so the two copies can never drift. Besides
 * is_read = 0 it applies UNREAD_BADGE_THREAD_EXCLUSION (db/accounts.ts):
 * unread messages in snoozed or muted threads do not count — exactly the
 * predicate getTotalUnreadCount() uses for the OS badge, so the switcher
 * badges always agree with it (snooze carry-over from task 2.2; mute from
 * the mail-organization spec). Thread states only filter here — read
 * state is never mutated — so clearing the flag restores the count.
 */
const UNREAD_BY_ACCOUNT_SQL = `
  SELECT account_id, COUNT(*) AS unread
  FROM messages
  WHERE is_read = 0
    AND ${UNREAD_BADGE_THREAD_EXCLUSION}
  GROUP BY account_id`

async function loadAccounts(
  executor: SqlExecutor
): Promise<{
  accounts: AccountInfo[]
  persistedActiveId: string | null
  effectiveColors: Record<string, string>
}> {
  const rows = await executor.select<AccountRow>(
    `SELECT id, type, email, display_name, status, last_sync_at,
            history_window, reminder_lead_minutes, sync_interval_minutes,
            instant_updates, auto_cc_json, auto_bcc_json, is_active
     FROM accounts
     ORDER BY created_at ASC, id ASC`
  )
  const unreadRows = await executor.select<{
    account_id: string
    unread: number
  }>(UNREAD_BY_ACCOUNT_SQL)
  const unreadByAccount = new Map(
    unreadRows.map((row) => [row.account_id, row.unread])
  )
  const accounts = rows.map((row) =>
    toAccountInfo(row, unreadByAccount.get(row.id) ?? 0)
  )
  const effectiveColors = buildEffectiveColors(
    await listAccountColorSources(executor)
  )
  // Last active account flag; first row wins if multiple are flagged.
  const persisted = rows.find((row) => row.is_active === 1)
  return {
    accounts,
    persistedActiveId: persisted?.id ?? null,
    effectiveColors,
  }
}

/** is_active row → first active-status account → none. */
function restoreActiveId(
  accounts: AccountInfo[],
  persistedActiveId: string | null
): string | null {
  if (
    persistedActiveId &&
    accounts.some((account) => account.id === persistedActiveId)
  ) {
    return persistedActiveId
  }
  return accounts.find((account) => account.status === "active")?.id ?? null
}

async function persistActiveAccount(
  executor: SqlExecutor,
  id: string
): Promise<void> {
  await executor.execute("UPDATE accounts SET is_active = 0")
  await executor.execute("UPDATE accounts SET is_active = 1 WHERE id = $1", [
    id,
  ])
}

let executorOverride: SqlExecutor | null = null
let initPromise: Promise<void> | null = null

function resolveExecutor(): SqlExecutor {
  return executorOverride ?? getExecutor()
}

/** Test hook: run store queries against `executor` (node:sqlite under
 * vitest); pass null to restore the production getExecutor() binding. */
export function setAccountStoreExecutor(executor: SqlExecutor | null): void {
  executorOverride = executor
}

async function runLoad(): Promise<void> {
  const { accounts, persistedActiveId, effectiveColors } = await loadAccounts(
    resolveExecutor()
  )
  useAccountStore.setState({
    accounts,
    activeAccountId: restoreActiveId(accounts, persistedActiveId),
    effectiveColors,
    loaded: true,
  })
}

export const useAccountStore = create<AccountState>((set, get) => ({
  accounts: [],
  activeAccountId: null,
  effectiveColors: {},
  loaded: false,

  init: () => {
    if (get().loaded) return Promise.resolve()
    // Single-flight while in flight; cleared on settle so a failure (or a
    // test reset) can retry and a completed load is never re-run.
    initPromise ??= runLoad().finally(() => {
      initPromise = null
    })
    return initPromise
  },

  reload: () => runLoad(),

  setActive: (id) => {
    const { accounts, activeAccountId } = get()
    if (
      !accounts.some((account) => account.id === id) ||
      activeAccountId === id
    ) {
      return Promise.resolve()
    }
    // Instant local switch first — consumers re-render from this state with
    // no network round-trip. The open thread belongs to the previous
    // account, so the reading pane must not try to load it there (it would
    // render "message not found"). Persistence is best-effort: a failed
    // write only means the selection is not restored on the next launch.
    set({ activeAccountId: id })
    useUiStore.getState().setActiveThread(null)
    return persistActiveAccount(resolveExecutor(), id).catch((error) => {
      console.warn("[account-store] failed to persist active account", error)
    })
  },

  refreshUnreadCounts: async () => {
    const unreadRows = await resolveExecutor().select<{
      account_id: string
      unread: number
    }>(UNREAD_BY_ACCOUNT_SQL)
    const unreadByAccount = new Map(
      unreadRows.map((row) => [row.account_id, row.unread])
    )
    set((state) => {
      let changed = false
      const accounts = state.accounts.map((account): AccountInfo => {
        const unreadCount = unreadByAccount.get(account.id) ?? 0
        if (unreadCount === account.unreadCount) return account
        changed = true
        return { ...account, unreadCount }
      })
      return changed ? { accounts } : state
    })
  },

  refreshProfileColors: async () => {
    const effectiveColors = buildEffectiveColors(
      await listAccountColorSources(resolveExecutor())
    )
    set({ effectiveColors })
  },

  effectiveColor: (accountId) => get().effectiveColors[accountId] ?? null,
}))

/** Startup hook for the shell: idempotent, and DB failures are logged and
 * swallowed so the UI still renders (empty switcher) without a database —
 * e.g. plain vite outside Tauri. */
export function initAccountStore(): Promise<void> {
  return useAccountStore
    .getState()
    .init()
    .catch((error) => {
      console.warn("[account-store] init failed; no accounts loaded", error)
    })
}

/** Stable-reference selector for the active account (identity is stable
 * while the accounts array is unchanged, so it is safe as a hook selector). */
export function selectActiveAccount(state: AccountState): AccountInfo | null {
  return (
    state.accounts.find((account) => account.id === state.activeAccountId) ??
    null
  )
}

export function useActiveAccount(): AccountInfo | null {
  return useAccountStore(selectActiveAccount)
}
