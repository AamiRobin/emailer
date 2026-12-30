import { decryptCredentials } from "../crypto/credentials"
import {
  listActiveAccounts,
  normalizeSyncIntervalMinutes,
} from "../db/accounts"
import { getExecutor } from "../db/executor"
import type { SecurityKind } from "../email/types"
import {
  imapIdleCancel,
  imapIdleWait,
  type IdleWaitStatus,
  type ImapParams,
} from "../email/invoke"

/**
 * IMAP instant updates (parity round 4): one IDLE watcher loop per active
 * IMAP account with `instant_updates` enabled and a scheduled cadence.
 *
 * When the server announces new mail (EXISTS / EXPUNGE / RECENT), the
 * loop calls the scheduler's refresh callback for that account — the
 * normal sync path (window, flags, rules, notifications) stays the single
 * source of truth; IDLE only tells us *when* to look. Servers that do not
 * advertise IDLE are remembered as unsupported and fall back to the
 * regular interval silently. Errors back off exponentially, and offline
 * periods pause the loop until the window reports `online`.
 *
 * The watcher is deliberately a plain class with injectable deps: the
 * scheduler owns the singleton and passes its refresh callback, while
 * tests drive the exact orchestration without Tauri or timers.
 */

export interface IdleAccount {
  id: string
  email: string
  imapHost: string | null
  imapPort: number | null
  imapSecurity: SecurityKind | null
  credentialsJson: string | null
  instantUpdates: boolean
  syncIntervalMinutes: number
}

export interface IdleWatcherDeps {
  listAccounts: () => Promise<IdleAccount[]>
  decryptPassword: (credentialsJson: string | null) => Promise<string | null>
  wait: (params: ImapParams, accountId: string) => Promise<IdleWaitStatus>
  cancel: (accountId: string) => Promise<void>
  refresh: (accountId: string) => void
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
  isOnline: () => boolean
  waitOnline: (signal: AbortSignal) => Promise<void>
  now: () => number
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

function waitForOnline(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    if (typeof window === "undefined") {
      resolve()
      return
    }
    const done = (): void => {
      window.removeEventListener("online", done)
      signal.removeEventListener("abort", done)
      resolve()
    }
    window.addEventListener("online", done, { once: true })
    signal.addEventListener("abort", done, { once: true })
  })
}

const DEFAULT_DEPS: Omit<IdleWatcherDeps, "refresh"> = {
  listAccounts: async () => {
    const rows = await listActiveAccounts(getExecutor())
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      imapHost: row.imap_host,
      imapPort: row.imap_port,
      imapSecurity: row.imap_security,
      credentialsJson: row.credentials_json,
      instantUpdates: row.instant_updates !== 0,
      syncIntervalMinutes: normalizeSyncIntervalMinutes(
        row.sync_interval_minutes
      ),
    }))
  },
  decryptPassword: async (credentialsJson) => {
    if (!credentialsJson) return null
    try {
      const credentials = await decryptCredentials<{ password?: string }>(
        credentialsJson
      )
      return credentials?.password ?? null
    } catch {
      return null
    }
  },
  wait: (params, accountId) => imapIdleWait(params, accountId),
  cancel: (accountId) => imapIdleCancel(accountId),
  sleep: abortableSleep,
  isOnline: () =>
    typeof navigator === "undefined" || navigator.onLine !== false,
  waitOnline: waitForOnline,
  now: () => Date.now(),
}

interface WatcherLoop {
  accountId: string
  signature: string
  abort: AbortController
}

export class IdleWatcher {
  private readonly deps: IdleWatcherDeps
  private readonly loops = new Map<string, WatcherLoop>()
  private readonly unsupported = new Map<string, string>()
  private running = false

  constructor(deps: Partial<IdleWatcherDeps> = {}) {
    this.deps = {
      ...DEFAULT_DEPS,
      refresh: () => {},
      ...deps,
    }
  }

  /** Start watching; `refresh` is invoked after the server announces a
   * change for an account (the scheduler's triggerRefresh). */
  start(refresh: (accountId: string) => void): void {
    this.stop()
    this.running = true
    this.deps.refresh = refresh
    void this.reconcile()
  }

  /** Stop every loop and cancel its in-flight Rust IDLE wait. */
  stop(): void {
    this.running = false
    for (const loop of this.loops.values()) this.cancelLoop(loop)
    this.loops.clear()
    this.unsupported.clear()
  }

  /**
   * Align running loops with the current active-account table. Called at
   * start and on every scheduled pass so account add/remove/reauth and
   * settings edits take effect without a restart.
   */
  async reconcile(): Promise<void> {
    if (!this.running) return
    let accounts: IdleAccount[]
    try {
      accounts = await this.deps.listAccounts()
    } catch (error) {
      console.warn("[idle-watcher] account list failed", error)
      return
    }
    if (!this.running) return

    const wanted = new Map<
      string,
      { account: IdleAccount; signature: string }
    >()
    for (const account of accounts) {
      if (
        !account.imapHost ||
        !account.imapPort ||
        !account.imapSecurity ||
        !account.instantUpdates ||
        account.syncIntervalMinutes <= 0
      ) {
        continue
      }
      const signature = JSON.stringify([
        account.imapHost,
        account.imapPort,
        account.imapSecurity,
        account.email,
        account.credentialsJson ?? "",
        account.instantUpdates,
        account.syncIntervalMinutes,
      ])
      wanted.set(account.id, { account, signature })
    }

    for (const [id, signature] of [...this.unsupported]) {
      if (wanted.get(id)?.signature !== signature) this.unsupported.delete(id)
    }
    for (const [id, loop] of [...this.loops]) {
      const next = wanted.get(id)
      if (!next || next.signature !== loop.signature) {
        this.loops.delete(id)
        this.cancelLoop(loop)
      }
    }
    for (const [id, entry] of wanted) {
      if (this.loops.has(id)) continue
      if (this.unsupported.get(id) === entry.signature) continue
      const loop: WatcherLoop = {
        accountId: id,
        signature: entry.signature,
        abort: new AbortController(),
      }
      this.loops.set(id, loop)
      void this.runLoop(entry.account, loop)
    }
  }

  private cancelLoop(loop: WatcherLoop): void {
    loop.abort.abort()
    void this.deps.cancel(loop.accountId).catch(() => {
      // No in-flight wait (or outside Tauri) — nothing to cancel.
    })
  }

  private async runLoop(account: IdleAccount, loop: WatcherLoop): Promise<void> {
    const signal = loop.abort.signal
    let backoffMs = 5_000
    try {
      while (this.running && !signal.aborted) {
        if (!this.deps.isOnline()) {
          await this.deps.waitOnline(signal)
          if (signal.aborted) break
        }
        const password = await this.deps.decryptPassword(
          account.credentialsJson
        )
        if (signal.aborted) break
        if (!password) break
        const params: ImapParams = {
          host: account.imapHost as string,
          port: account.imapPort as number,
          security: account.imapSecurity as SecurityKind,
          username: account.email,
          password,
          acceptInvalidCerts: false,
        }
        try {
          const status = await this.deps.wait(params, account.id)
          if (signal.aborted) break
          backoffMs = 5_000
          if (status === "changed") {
            this.deps.refresh(account.id)
            continue
          }
          if (status === "unsupported") {
            this.unsupported.set(account.id, loop.signature)
            break
          }
          if (status === "cancelled") break
          // "timeout": the server-side IDLE window elapsed cleanly; reconnect
          // immediately and re-issue IDLE (RFC 2177 recommends ≤ 29 min).
        } catch (error) {
          if (signal.aborted) break
          const message = error instanceof Error ? error.message : String(error)
          console.warn(`[idle-watcher] ${account.email}: ${message}`)
          await this.deps.sleep(backoffMs, signal)
          backoffMs = Math.min(backoffMs * 2, 300_000)
        }
      }
    } finally {
      if (this.loops.get(account.id) === loop) this.loops.delete(account.id)
    }
  }
}

/** Process-wide watcher the scheduler starts/stops. */
export const idleWatcher = new IdleWatcher()
