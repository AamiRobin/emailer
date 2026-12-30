import { useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  loadAutoReplySettingsFor,
  saveAutoReplySettingsFor,
} from "@/services/settings/auto-replies"
import type { AutoReplyAudience } from "@/services/email/types"
import type { AccountInfo } from "@/stores/account-store"
import { localInputToUnix, unixToLocalInput } from "./auto-reply-datetime"

/**
 * Server-side vacation responder editor for Gmail and Microsoft 365
 * accounts. IMAP accounts don't open this dialog (their row has no
 * button) — the help center points them at webmail/Sieve instead.
 *
 * The mail server owns the state: opening fetches the current vacation
 * settings, saving writes them back and closes. Nothing is cached
 * locally, so the same mailbox edited in webmail stays consistent.
 */

const GMAIL_AUDIENCE: Record<AutoReplyAudience, string> = {
  everyone: "Everyone",
  contacts: "Contacts only",
  organization: "My domain only",
}

const MICROSOFT_AUDIENCE: Record<AutoReplyAudience, string> = {
  everyone: "Everyone",
  contacts: "Contacts only",
  organization: "No one outside my organization",
}

interface AutoReplyDialogProps {
  account: AccountInfo | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AutoReplyDialog({
  account,
  open,
  onOpenChange,
}: AutoReplyDialogProps) {
  const isGmail = account?.type === "gmail"
  const isMicrosoft = account?.type === "microsoft"
  const supported = isGmail || isMicrosoft
  const accountId = account?.id

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [subject, setSubject] = useState("")
  const [body, setBody] = useState("")
  const [startValue, setStartValue] = useState("")
  const [endValue, setEndValue] = useState("")
  const [audience, setAudience] = useState<AutoReplyAudience>("everyone")
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !accountId || !supported) return
    let cancelled = false
    void loadAutoReplySettingsFor(accountId)
      .then((loaded) => {
        if (cancelled) return
        setEnabled(loaded.settings.enabled)
        setSubject(loaded.settings.subject)
        setBody(loaded.settings.body)
        setStartValue(unixToLocalInput(loaded.settings.startsAt))
        setEndValue(unixToLocalInput(loaded.settings.endsAt))
        setAudience(loaded.settings.audience)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setLoadError(
          error instanceof Error
            ? error.message
            : "Could not load automatic reply settings."
        )
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, accountId, supported])

  async function handleSave(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!accountId || !supported) return
    const startsAt = localInputToUnix(startValue)
    const endsAt = localInputToUnix(endValue)
    if ((startValue && startsAt === null) || (endValue && endsAt === null)) {
      setSaveError("Enter valid start and end dates.")
      return
    }
    if ((startValue === "") !== (endValue === "")) {
      setSaveError(
        "Set both a start and an end time, or leave both empty for no schedule."
      )
      return
    }
    if (startsAt !== null && endsAt !== null && endsAt <= startsAt) {
      setSaveError("The end time must be after the start time.")
      return
    }
    if (enabled && body.trim() === "") {
      setSaveError("Enter the automatic reply message.")
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      await saveAutoReplySettingsFor(accountId, {
        enabled,
        subject: isGmail ? subject : "",
        body,
        startsAt,
        endsAt,
        audience,
      })
      toast.success("Automatic replies updated")
      onOpenChange(false)
    } catch (error) {
      setSaveError(
        error instanceof Error
          ? error.message
          : "Could not save automatic replies."
      )
    } finally {
      setSaving(false)
    }
  }

  const audienceLabels = isMicrosoft ? MICROSOFT_AUDIENCE : GMAIL_AUDIENCE

  return (
    <Dialog open={open && account !== null} onOpenChange={onOpenChange}>
      {account && (
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Automatic replies</DialogTitle>
            <DialogDescription>
              Reply automatically to incoming mail for{" "}
              <span className="font-medium">{account.email}</span>. The
              responder runs on {isMicrosoft ? "Microsoft 365" : "Gmail"}&apos;s
              server, so it answers even while Emailer is closed.
            </DialogDescription>
          </DialogHeader>

          {loading ? (
            <div
              role="status"
              className="flex items-center gap-2 py-4 text-sm text-muted-foreground"
            >
              <Loader2 className="size-4 animate-spin" aria-hidden />
              Loading automatic reply settings…
            </div>
          ) : loadError ? (
            <div className="grid gap-3">
              <p role="alert" className="text-sm text-destructive">
                {loadError}
              </p>
              <DialogFooter>
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  Dismiss
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <form onSubmit={(event) => void handleSave(event)} className="grid gap-4">
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
                <div className="grid gap-0.5">
                  <Label htmlFor="auto-reply-enabled">
                    Automatic replies on
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {enabled
                      ? "Anyone who writes receives your message once per sender."
                      : "Turn on to start answering incoming mail."}
                  </p>
                </div>
                <Switch
                  id="auto-reply-enabled"
                  checked={enabled}
                  onCheckedChange={setEnabled}
                />
              </div>

              {isGmail && (
                <div className="grid gap-1.5">
                  <Label htmlFor="auto-reply-subject">Subject</Label>
                  <Input
                    id="auto-reply-subject"
                    placeholder="Out of office"
                    value={subject}
                    onChange={(event) => setSubject(event.target.value)}
                  />
                </div>
              )}

              <div className="grid gap-1.5">
                <Label htmlFor="auto-reply-body">Message</Label>
                <Textarea
                  id="auto-reply-body"
                  rows={4}
                  placeholder="I'm away until Monday and will reply when I'm back."
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                />
                {isMicrosoft && (
                  <p className="text-xs text-muted-foreground">
                    Microsoft 365 sends the same message inside and outside
                    your organization and has no subject line.
                  </p>
                )}
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="auto-reply-audience">Reply to</Label>
                <Select
                  items={audienceLabels}
                  value={audience}
                  onValueChange={(next) => {
                    if (
                      next === "everyone" ||
                      next === "contacts" ||
                      next === "organization"
                    ) {
                      setAudience(next)
                    }
                  }}
                >
                  <SelectTrigger
                    id="auto-reply-audience"
                    aria-label="Who receives automatic replies"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(
                      ["everyone", "contacts", "organization"] as const
                    ).map((value) => (
                      <SelectItem key={value} value={value}>
                        {audienceLabels[value]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-2">
                <div className="flex items-center justify-between">
                  <Label>Schedule</Label>
                  <span className="text-xs text-muted-foreground">
                    Optional — leave both empty to reply continuously
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1">
                    <Label
                      htmlFor="auto-reply-start"
                      className="text-xs text-muted-foreground"
                    >
                      Start
                    </Label>
                    <Input
                      id="auto-reply-start"
                      type="datetime-local"
                      value={startValue}
                      onChange={(event) => setStartValue(event.target.value)}
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label
                      htmlFor="auto-reply-end"
                      className="text-xs text-muted-foreground"
                    >
                      End
                    </Label>
                    <Input
                      id="auto-reply-end"
                      type="datetime-local"
                      value={endValue}
                      onChange={(event) => setEndValue(event.target.value)}
                    />
                  </div>
                </div>
              </div>

              {saveError && (
                <p role="alert" className="text-sm text-destructive">
                  {saveError}
                </p>
              )}

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving && (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  )}
                  Save changes
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      )}
    </Dialog>
  )
}
