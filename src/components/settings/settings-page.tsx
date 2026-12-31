import { useState } from "react"
import {
  Archive,
  ArrowDownUp,
  ArrowLeft,
  Ban,
  Bell,
  BookOpen,
  Calendar,
  CalendarClock,
  CircleHelp,
  Database,
  DatabaseBackup,
  Filter,
  KeyRound,
  Keyboard,
  ListChecks,
  MailWarning,
  MailX,
  Monitor,
  Palette,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Tags,
  Users,
  UserRound,
  Zap,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { AccountsSection } from "@/components/settings/accounts-section"
import { AddressBookSection } from "@/components/settings/address-book-section"
import { AiSection } from "@/components/settings/ai-section"
import { AppearanceSection } from "@/components/settings/appearance-section"
import { AttachmentSecuritySection } from "@/components/settings/attachment-security-section"
import { AutoArchiveSection } from "@/components/settings/auto-archive-section"
import { BackupSection } from "@/components/settings/backup-section"
import { CalendarSection } from "@/components/settings/calendar-section"
import { BlockedSendersSection } from "@/components/settings/blocked-senders-section"
import { CategoriesSection } from "@/components/settings/categories-section"
import { DataPortabilitySection } from "@/components/settings/data-portability-section"
import { DesktopSection } from "@/components/settings/desktop-section"
import { DeliverySchedulesSection } from "@/components/settings/delivery-schedules-section"
import { HelpSection } from "@/components/help/help-center"
import { JunkFilterSection } from "@/components/settings/junk-filter-section"
import { NotificationsSection } from "@/components/settings/notifications-section"
import { PgpSection } from "@/components/settings/pgp-section"
import { QuickStepsSection } from "@/components/settings/quick-steps-section"
import { ReadingSection } from "@/components/settings/reading-section"
import { RulesSection } from "@/components/settings/rules-section"
import { ShortcutsSection } from "@/components/settings/shortcuts-section"
import { SnippetsSection } from "@/components/settings/snippets-section"
import { StorageSection } from "@/components/settings/storage-section"
import { SubscriptionsSection } from "@/components/settings/subscriptions-section"
import { UpdatesSection } from "@/components/settings/updates-section"
import { useUiStore } from "@/stores/ui-store"

/**
 * The settings page (task 11.1). Replaces the mailbox panes while
 * ui-store.view.kind === "settings" (the shell swaps it in); the sidebar
 * Settings entry navigates here. The back control restores the mailbox
 * view the user came from via the store's previousView mechanism — the
 * same restore path clearSearch uses (ui-store never records settings
 * views as previousView, so back always lands on real mailbox state,
 * defaulting to the inbox).
 *
 * Section selection is internal state on purpose: ui-store only carries
 * the coarse view kind (design D5), and the mailbox-ui spec does not
 * deep-link individual settings sections.
 */

type SettingsSectionId =
  | "accounts"
  | "address-book"
  | "calendar"
  | "pgp"
  | "attachment-security"
  | "junk-filter"
  | "data-portability"
  | "backup"
  | "storage"
  | "updates"
  | "desktop"
  | "appearance"
  | "reading"
  | "ai"
  | "notifications"
  | "rules"
  | "categories"
  | "quick-steps"
  | "blocked-senders"
  | "subscriptions"
  | "delivery-schedules"
  | "auto-archive"
  | "shortcuts"
  | "snippets"
  | "help"

type SettingsGroup =
  | "Accounts"
  | "Appearance & Reading"
  | "Automation"
  | "Privacy & Security"
  | "Data & System"

const SECTION_GROUPS: SettingsGroup[] = [
  "Accounts",
  "Appearance & Reading",
  "Automation",
  "Privacy & Security",
  "Data & System",
]

const SECTION_GROUP_MAP: Record<SettingsSectionId, SettingsGroup> = {
  accounts: "Accounts",
  "address-book": "Accounts",
  calendar: "Accounts",
  appearance: "Appearance & Reading",
  reading: "Appearance & Reading",
  notifications: "Appearance & Reading",
  shortcuts: "Appearance & Reading",
  snippets: "Appearance & Reading",
  rules: "Automation",
  categories: "Automation",
  "quick-steps": "Automation",
  "blocked-senders": "Automation",
  subscriptions: "Automation",
  "delivery-schedules": "Automation",
  "auto-archive": "Automation",
  ai: "Automation",
  pgp: "Privacy & Security",
  "attachment-security": "Privacy & Security",
  "junk-filter": "Privacy & Security",
  "data-portability": "Data & System",
  backup: "Data & System",
  storage: "Data & System",
  desktop: "Data & System",
  updates: "Data & System",
  help: "Data & System",
}

const SECTIONS: {
  id: SettingsSectionId
  label: string
  icon: LucideIcon
  /** Extra search terms matching this section beyond its display label
   * (settings search field, parity round 4). */
  keywords: string[]
}[] = [
  {
    id: "accounts",
    label: "Accounts",
    icon: UserRound,
    keywords: [
      "account",
      "email",
      "gmail",
      "outlook",
      "microsoft",
      "imap",
      "sign in",
      "reauth",
      "history",
      "reminders",
      "profiles",
    ],
  },
  // CardDAV address-book sync (parity-round-2 task 4.3, spec contacts):
  // connect/disconnect, sync status, sealed-password note.
  {
    id: "address-book",
    label: "Address book",
    icon: Users,
    keywords: ["contacts", "carddav", "address book", "sync"],
  },
  // Calendar sources (task 5.2, spec calendar): Google/CalDAV connect,
  // discovery and removal.
  {
    id: "calendar",
    label: "Calendar",
    icon: Calendar,
    keywords: ["caldav", "google calendar", "microsoft calendar", "events"],
  },
  {
    id: "pgp",
    label: "Encryption",
    icon: KeyRound,
    keywords: ["pgp", "openpgp", "keys", "encrypt", "decrypt", "sign"],
  },
  {
    id: "attachment-security",
    label: "Attachment security",
    icon: ShieldAlert,
    keywords: ["virus", "virustotal", "malware", "attachments", "scan"],
  },
  {
    id: "junk-filter",
    label: "Junk filter",
    icon: MailWarning,
    keywords: ["spam", "junk", "filter", "block"],
  },
  {
    id: "data-portability",
    label: "Import & export",
    icon: ArrowDownUp,
    keywords: ["eml", "mbox", "import", "export", "mail"],
  },
  // Portable backup/restore (parity-round-3 tasks 5.1–5.5, design D4):
  // checksummed .emailer-backup export + replace/merge restore.
  {
    id: "backup",
    label: "Backup & restore",
    icon: DatabaseBackup,
    keywords: ["backup", "restore", "archive", "move machine", "export"],
  },
  // Storage usage + delete-all-local-data (tasks 1.6/1.7, settings spec).
  {
    id: "storage",
    label: "Storage",
    icon: Database,
    keywords: ["disk", "space", "reset", "delete all", "data", "cache"],
  },
  {
    id: "updates",
    label: "Updates",
    icon: RefreshCw,
    keywords: ["version", "beta", "stable", "upgrade", "release"],
  },
  {
    id: "desktop",
    label: "Desktop",
    icon: Monitor,
    keywords: ["tray", "autostart", "shortcut", "mailto", "default", "titlebar"],
  },
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    keywords: ["theme", "dark", "light", "accent", "color", "font", "density"],
  },
  {
    id: "reading",
    label: "Reading",
    icon: BookOpen,
    keywords: [
      "reading pane",
      "mark read",
      "images",
      "allowed senders",
      "notifications",
    ],
  },
  // AI assistance (task 4.2, spec ai-assistance): provider configuration,
  // per-surface toggles and cache management.
  {
    id: "ai",
    label: "AI",
    icon: Sparkles,
    keywords: [
      "assistant",
      "openai",
      "anthropic",
      "gemini",
      "ollama",
      "semantic",
      "voice",
      "models",
    ],
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: Bell,
    keywords: ["sounds", "alerts", "vip", "mute", "rules"],
  },
  {
    id: "rules",
    label: "Rules",
    icon: Filter,
    keywords: ["filters", "automation", "auto", "organize"],
  },
  // Category tabs (task 3.5): the inbox category tab row's visibility +
  // the on-demand back-categorization launch.
  {
    id: "categories",
    label: "Categories",
    icon: Tags,
    keywords: ["tabs", "primary", "updates", "promotions", "social"],
  },
  // Quick steps (task 3.2): the manage UI for the 3.1 service — chains of
  // actions runnable from the context menu, the palette, or a digit key.
  {
    id: "quick-steps",
    label: "Quick steps",
    icon: ListChecks,
    keywords: ["actions", "automation", "batch", "shortcut"],
  },
  {
    id: "blocked-senders",
    label: "Blocked senders",
    icon: Ban,
    keywords: ["block", "spam", "blocklist"],
  },
  // Subscription manager (task 3.6): detected newsletter senders +
  // unsubscribed senders, with bulk unsubscribe.
  {
    id: "subscriptions",
    label: "Subscriptions",
    icon: MailX,
    keywords: ["unsubscribe", "newsletters", "senders"],
  },
  {
    id: "delivery-schedules",
    label: "Delivery schedules",
    icon: CalendarClock,
    keywords: ["newsletters", "hold", "schedule", "bundles"],
  },
  {
    id: "auto-archive",
    label: "Auto-archive",
    icon: Archive,
    keywords: ["archive", "old mail", "cleanup"],
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    icon: Keyboard,
    keywords: ["keyboard", "keys", "bindings", "hotkeys"],
  },
  {
    id: "snippets",
    label: "Snippets",
    icon: Zap,
    keywords: ["templates", "variables", "canned"],
  },
  // Help center (task 2.9): the settings-page entry point; the palette's
  // "Open help center" command opens the same center as a dialog.
  {
    id: "help",
    label: "Help",
    icon: CircleHelp,
    keywords: ["help", "docs", "guide", "search", "faq"],
  },
]

/**
 * Renders the active section's content.
 */
function ActiveSection({ id }: { id: SettingsSectionId }) {
  switch (id) {
    case "accounts":
      return <AccountsSection />
    case "address-book":
      return <AddressBookSection />
    case "calendar":
      return <CalendarSection />
    case "pgp":
      return <PgpSection />
    case "attachment-security":
      return <AttachmentSecuritySection />
    case "junk-filter":
      return <JunkFilterSection />
    case "data-portability":
      return <DataPortabilitySection />
    case "backup":
      return <BackupSection />
    case "storage":
      return <StorageSection />
    case "updates":
      return <UpdatesSection />
    case "desktop":
      return <DesktopSection />
    case "appearance":
      return <AppearanceSection />
    case "reading":
      return <ReadingSection />
    case "ai":
      return <AiSection />
    case "notifications":
      return <NotificationsSection />
    case "rules":
      return <RulesSection />
    case "categories":
      return <CategoriesSection />
    case "quick-steps":
      return <QuickStepsSection />
    case "blocked-senders":
      return <BlockedSendersSection />
    case "subscriptions":
      return <SubscriptionsSection />
    case "delivery-schedules":
      return <DeliverySchedulesSection />
    case "auto-archive":
      return <AutoArchiveSection />
    case "shortcuts":
      return <ShortcutsSection />
    case "snippets":
      return <SnippetsSection />
    case "help":
      return <HelpSection />
  }
}

export function SettingsPage() {
  const [section, setSection] = useState<SettingsSectionId>("accounts")
  const [query, setQuery] = useState("")
  const setView = useUiStore((state) => state.setView)
  const previousView = useUiStore((state) => state.previousView)
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const visibleSections =
    terms.length === 0
      ? SECTIONS
      : SECTIONS.filter(({ label, keywords }) => {
          const haystack = `${label} ${keywords.join(" ")}`.toLowerCase()
          return terms.every((term) => haystack.includes(term))
        })

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 px-4">
        <Button
          variant="ghost"
          size="sm"
          aria-label="Back to mailbox"
          onClick={() => setView(previousView)}
        >
          <ArrowLeft />
          Back
        </Button>
        <Separator
          orientation="vertical"
          className="h-5 data-vertical:self-center dark:bg-foreground/20"
        />
        <h1 className="truncate text-lg font-semibold text-foreground">
          Settings
        </h1>
      </div>
      <Separator />
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Settings sections"
          className="flex min-h-0 w-52 shrink-0 flex-col gap-2 p-2"
        >
          <div className="relative shrink-0">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search settings"
              aria-label="Search settings"
              className="h-8 pl-8 text-sm"
            />
          </div>
          <div className="relative min-h-0 flex-1">
            <ScrollArea className="h-full pr-1">
              <div className="grid content-start gap-3 pb-6">
              {SECTION_GROUPS.map((group) => {
                const items = visibleSections.filter(
                  ({ id }) => SECTION_GROUP_MAP[id] === group
                )
                if (items.length === 0) return null
                return (
                  <div key={group} className="grid gap-0.5">
                    <p className="px-2 pb-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      {group}
                    </p>
                    {items.map(({ id, label, icon: Icon }) => (
                      <button
                        key={id}
                        type="button"
                        aria-current={section === id ? "true" : undefined}
                        className={cn(
                          buttonVariants({ variant: "ghost", size: "sm" }),
                          "w-full justify-start",
                          section === id &&
                            "bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground dark:hover:bg-sidebar-accent dark:hover:text-sidebar-accent-foreground"
                        )}
                        onClick={() => setSection(id)}
                      >
                        <Icon />
                        {label}
                      </button>
                    ))}
                  </div>
                )
              })}
              {visibleSections.length === 0 && (
                <p
                  data-testid="settings-search-empty"
                  className="px-2 py-3 text-xs text-muted-foreground"
                >
                  No settings match “{query.trim()}”.
                </p>
                )}
              </div>
            </ScrollArea>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-background to-transparent"
            />
          </div>
        </nav>
        <Separator orientation="vertical" />
        <ScrollArea className="min-w-0 flex-1">
          <div className="mx-auto max-w-[52rem] p-6">
            <ActiveSection id={section} />
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}
