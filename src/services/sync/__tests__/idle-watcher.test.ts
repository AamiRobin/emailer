import { afterEach, describe, expect, it, vi, type Mock } from "vitest"

import type {
  IdleWaitStatus,
  ImapParams,
} from "@/services/email/invoke"
import {
  IdleWatcher,
  type IdleAccount,
  type IdleWatcherDeps,
} from "../idle-watcher"

function account(overrides: Partial<IdleAccount> = {}): IdleAccount {
  return {
    id: "acc-1",
    email: "me@example.com",
    imapHost: "imap.example.com",
    imapPort: 993,
    imapSecurity: "tls",
    credentialsJson: "sealed",
    instantUpdates: true,
    syncIntervalMinutes: 1,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

/** Let the watcher loop advance through its pending microtasks. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

function makeWatcher(
  overrides: Partial<IdleWatcherDeps> & {
    accounts?: IdleAccount[]
  } = {}
): { watcher: IdleWatcher; refresh: Mock } {
  const refresh = vi.fn()
  const watcher = new IdleWatcher({
    listAccounts: async () => overrides.accounts ?? [account()],
    decryptPassword: async () => "app-password",
    wait: async () => "cancelled",
    cancel: async () => {},
    sleep: async () => {},
    isOnline: () => true,
    waitOnline: async () => {},
    ...overrides,
  })
  return { watcher, refresh }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("IdleWatcher", () => {
  it("triggers a refresh when new mail is announced, then re-enters IDLE", async () => {
    const statuses: IdleWaitStatus[] = ["changed", "cancelled"]
    const wait: Mock<(params: ImapParams) => Promise<IdleWaitStatus>> = vi.fn(
      async () => statuses.shift() ?? "cancelled"
    )
    const { watcher, refresh } = makeWatcher({
      wait,
      decryptPassword: async () => "app-password",
    })

    watcher.start(refresh)
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2))
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith("acc-1")
    expect(wait.mock.calls[0]?.[0]).toMatchObject({
      host: "imap.example.com",
      port: 993,
      security: "tls",
      username: "me@example.com",
      password: "app-password",
    })
    watcher.stop()
  })

  it("skips manual-only, disabled and non-IMAP accounts", async () => {
    const wait = vi.fn(async () => "cancelled" as IdleWaitStatus)
    const { watcher, refresh } = makeWatcher({
      accounts: [
        account({ id: "disabled", instantUpdates: false }),
        account({ id: "manual", syncIntervalMinutes: 0 }),
        account({ id: "nohost", imapHost: null }),
      ],
      wait,
    })

    watcher.start(refresh)
    await flushMicrotasks()
    expect(wait).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    watcher.stop()
  })

  it("remembers servers without IDLE and does not reconnect on reconcile", async () => {
    const wait = vi.fn(async () => "unsupported" as IdleWaitStatus)
    const { watcher, refresh } = makeWatcher({ wait })

    watcher.start(refresh)
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(1))
    await flushMicrotasks()
    await watcher.reconcile()
    await flushMicrotasks()
    expect(wait).toHaveBeenCalledTimes(1)
    watcher.stop()
  })

  it("backs off and retries after connection errors", async () => {
    const sleep = vi.fn(async () => {})
    let attempts = 0
    const wait = vi.fn(async (): Promise<IdleWaitStatus> => {
      attempts += 1
      if (attempts === 1) throw new Error("connection reset")
      return "cancelled"
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { watcher, refresh } = makeWatcher({ wait, sleep })

    watcher.start(refresh)
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2))
    expect(sleep).toHaveBeenCalledWith(5000, expect.any(AbortSignal))
    expect(refresh).not.toHaveBeenCalled()
    watcher.stop()
  })

  it("waits for connectivity while offline", async () => {
    const online = deferred<void>()
    let connected = false
    const wait = vi.fn(async () => "cancelled" as IdleWaitStatus)
    const { watcher, refresh } = makeWatcher({
      wait,
      isOnline: () => connected,
      waitOnline: () => online.promise,
    })

    watcher.start(refresh)
    await Promise.resolve()
    expect(wait).not.toHaveBeenCalled()

    connected = true
    online.resolve()
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(1))
    watcher.stop()
  })

  it("cancels the in-flight Rust wait on stop", async () => {
    const pending = deferred<IdleWaitStatus>()
    const cancel = vi.fn(async () => {
      pending.resolve("cancelled")
    })
    const wait = vi.fn(() => pending.promise)
    const { watcher, refresh } = makeWatcher({ wait, cancel })

    watcher.start(refresh)
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(1))
    watcher.stop()
    expect(cancel).toHaveBeenCalledWith("acc-1")
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(1))
  })

  it("restarts a loop when an account's credentials change", async () => {
    let current = account({ credentialsJson: "old-envelope" })
    let pending = deferred<IdleWaitStatus>()
    const cancel = vi.fn(async () => {
      pending.resolve("cancelled")
    })
    const wait = vi.fn(() => {
      pending = deferred<IdleWaitStatus>()
      return pending.promise
    })
    const { watcher, refresh } = makeWatcher({
      listAccounts: async () => [current],
      cancel,
      wait,
    })

    watcher.start(refresh)
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(1))
    current = account({ credentialsJson: "new-envelope" })
    await watcher.reconcile()
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith("acc-1"))
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2))
    watcher.stop()
  })
})
