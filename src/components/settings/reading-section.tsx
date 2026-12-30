import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { getNotificationsEnabled } from "@/services/db/settings"
import { getExecutor } from "@/services/db/executor"
import {
  listAllowedSenders,
  removeSender,
  type AllowedSenderRow,
} from "@/services/db/image-allowlist"
import { setNotificationsEnabled } from "@/services/notifications/new-mail-notifier"
import {
  getMarkReadTiming,
  setMarkReadTimingPreference,
  setReadingPanePreference,
  type MarkReadTiming,
} from "@/services/settings/preferences"
import type { ReadingPanePosition } from "@/stores/ui-store"
import { useUiStore } from "@/stores/ui-store"

/**
 * Settings "Reading" section (tasks 11.2/11.3): the default reading-pane
 * position (persisted through the settings table and applied to the
 * ui-store live — the same API the shell's pane switcher uses), the
 * new-mail notification toggle (persisted via the notifier's
 * setNotificationsEnabled, which also invalidates its settings cache),
 * the mark-as-read timing (immediate / 2s / 5s / never — only gating the
 * reading pane's open seam; manual mark controls and rules keep marking
 * read), and the allowlisted remote-image senders (revocable per row).
 * Unread counts are unaffected by the notification toggle — it only gates
 * the OS notification, not the badge computations.
 */

const PANE_OPTIONS: { value: ReadingPanePosition; label: string }[] = [
  { value: "right", label: "Right" },
  { value: "bottom", label: "Bottom" },
  { value: "hidden", label: "Hidden" },
]

const PANE_HINTS: Record<ReadingPanePosition, string> = {
  right: "Classic three-pane layout",
  bottom: "List stacked over the message",
  hidden: "Two-pane; messages open full-width",
}

const MARK_READ_OPTIONS: { value: MarkReadTiming; label: string }[] = [
  { value: "immediate", label: "Immediately" },
  { value: "2s", label: "After 2 seconds" },
  { value: "5s", label: "After 5 seconds" },
  { value: "never", label: "Never" },
]

const MARK_READ_ITEMS: Record<MarkReadTiming, string> = {
  immediate: "Immediately",
  "2s": "After 2 seconds",
  "5s": "After 5 seconds",
  never: "Never",
}

export function ReadingSection() {
  const readingPane = useUiStore((state) => state.readingPane)
  const [notifications, setNotifications] = useState(true)
  const [markReadTiming, setMarkReadTiming] =
    useState<MarkReadTiming>("immediate")
  const [allowedSenders, setAllowedSenders] = useState<AllowedSenderRow[]>([])
  // Set as soon as the user changes a control: the async initial load must
  // never clobber a change with a stale DB read.
  const dirtyRef = useRef(false)
  const markReadDirtyRef = useRef(false)

  // Load the persisted toggles once (the shell only mounts this page after
  // bootstrap(), so the executor is available). The pane position needs no
  // load — the ui-store is the live source, seeded at boot by
  // applyBootPreferences. Failures keep the defaults.
  useEffect(() => {
    try {
      void getNotificationsEnabled(getExecutor())
        .then((enabled) => {
          if (!dirtyRef.current) setNotifications(enabled)
        })
        .catch(() => {})
      void getMarkReadTiming(getExecutor())
        .then((timing) => {
          if (!markReadDirtyRef.current) setMarkReadTiming(timing)
        })
        .catch(() => {})
      void listAllowedSenders(getExecutor())
        .then(setAllowedSenders)
        .catch(() => {})
    } catch (error) {
      console.warn("[reading] preference load failed", error)
    }
  }, [])

  function changePane(position: ReadingPanePosition): void {
    try {
      // Persists to the settings table, then updates the ui-store (live
      // re-layout; the shell's boot hook re-applies it on restart).
      void setReadingPanePreference(getExecutor(), position).catch((error) => {
        console.warn("[reading] failed to persist pane position", error)
      })
    } catch (error) {
      console.warn("[reading] failed to persist pane position", error)
    }
  }

  async function changeNotifications(enabled: boolean): Promise<void> {
    const previous = notifications
    dirtyRef.current = true
    setNotifications(enabled)
    try {
      // Persists AND refreshes the notifier's in-memory cache (30s TTL),
      // so the flip takes effect on the very next sync pass.
      await setNotificationsEnabled(enabled)
    } catch (error) {
      setNotifications(previous)
      console.warn("[reading] failed to persist notifications", error)
    }
  }

  async function changeMarkReadTiming(timing: MarkReadTiming): Promise<void> {
    const previous = markReadTiming
    markReadDirtyRef.current = true
    setMarkReadTiming(timing)
    try {
      // Persists to the settings table; the open seam reads it fresh on
      // every open, so no cache invalidation is needed.
      await setMarkReadTimingPreference(getExecutor(), timing)
    } catch (error) {
      setMarkReadTiming(previous)
      console.warn("[reading] failed to persist mark-as-read timing", error)
    }
  }

  async function revokeAllowedSender(row: AllowedSenderRow): Promise<void> {
    const previous = allowedSenders
    setAllowedSenders((current) =>
      current.filter(
        (entry) =>
          !(
            entry.accountId === row.accountId &&
            entry.senderEmail === row.senderEmail
          )
      )
    )
    try {
      await removeSender(getExecutor(), row.accountId, row.senderEmail)
    } catch (error) {
      setAllowedSenders(previous)
      console.warn("[reading] failed to revoke allowed sender", error)
    }
  }

  return (
    <section aria-label="Reading" className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold text-foreground">Reading</h2>
        <p className="text-sm text-muted-foreground">
          How the mailbox is laid out and when you are notified about new mail.
        </p>
      </div>
      <div className="divide-y divide-border">
        <div className="flex items-center justify-between gap-6 py-3">
          <div className="grid gap-0.5">
            <Label htmlFor="reading-pane-position">Reading pane</Label>
            <p className="text-xs text-muted-foreground">
              {PANE_HINTS[readingPane]}.
            </p>
          </div>
          <Select
            value={readingPane}
            items={Object.fromEntries(
              PANE_OPTIONS.map((option) => [option.value, option.label])
            )}
            onValueChange={(value) =>
              changePane(String(value) as ReadingPanePosition)
            }
          >
            <SelectTrigger id="reading-pane-position" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PANE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center justify-between gap-6 py-3">
          <div className="grid gap-0.5">
            <Label htmlFor="reading-notifications">
              New-mail notifications
            </Label>
            <p className="text-xs text-muted-foreground">
              Show a system notification when sync finds new messages. Unread
              badges are always kept up to date.
            </p>
          </div>
          <Switch
            id="reading-notifications"
            checked={notifications}
            onCheckedChange={(checked) => {
              void changeNotifications(checked)
            }}
          />
        </div>
        <div className="flex items-center justify-between gap-6 py-3">
          <div className="grid gap-0.5">
            <Label htmlFor="reading-mark-read-timing">Mark as read</Label>
            <p className="text-xs text-muted-foreground">
              When opening a message marks it read. Manual mark read/unread and
              rules always work as usual.
            </p>
          </div>
          <Select
            value={markReadTiming}
            items={MARK_READ_ITEMS}
            onValueChange={(value) =>
              void changeMarkReadTiming(String(value) as MarkReadTiming)
            }
          >
            <SelectTrigger
              id="reading-mark-read-timing"
              className="w-40"
              aria-label="Mark as read on open"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MARK_READ_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-2 py-3" data-testid="allowed-senders">
          <div className="grid gap-0.5">
            <span className="text-sm font-medium text-foreground">
              Allowed senders for remote images
            </span>
            <p className="text-xs text-muted-foreground">
              Senders whose images load automatically. Revoke one to block its
              images again.
            </p>
          </div>
          {allowedSenders.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No senders are allowed yet. Use “Always allow” on a message to
              add one.
            </p>
          ) : (
            <ul className="grid gap-1">
              {allowedSenders.map((row) => (
                <li
                  key={`${row.accountId}:${row.senderEmail}`}
                  className="flex items-center justify-between gap-3 rounded-md border px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm text-foreground">
                      {row.senderEmail}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {row.accountEmail}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${row.senderEmail} from ${row.accountEmail}`}
                    onClick={() => void revokeAllowedSender(row)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  )
}
