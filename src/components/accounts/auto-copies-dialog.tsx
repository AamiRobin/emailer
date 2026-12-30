import { useState } from "react"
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
  formatAddressListInput,
  parseAddressListInput,
} from "@/services/composer/auto-copies-parse"
import { setAccountAutoCopies } from "@/services/db/accounts"
import { getExecutor } from "@/services/db/executor"
import type { AccountInfo } from "@/stores/account-store"
import { useAccountStore } from "@/stores/account-store"

/**
 * Per-account automatic Cc/Bcc editor. New messages, replies, reply-alls
 * and forwards from this account start with these copies in Cc/Bcc — as
 * ordinary visible recipients the user can remove before sending. Resumed
 * drafts keep their saved recipients; system replies (read receipts,
 * unsubscribe requests) never receive these copies.
 */

interface AutoCopiesDialogProps {
  account: AccountInfo | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AutoCopiesDialog({
  account,
  open,
  onOpenChange,
}: AutoCopiesDialogProps) {
  const [ccInput, setCcInput] = useState(() =>
    formatAddressListInput(account?.autoCc ?? [])
  )
  const [bccInput, setBccInput] = useState(() =>
    formatAddressListInput(account?.autoBcc ?? [])
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function handleSave(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!account) return
    let cc
    let bcc
    try {
      cc = parseAddressListInput(ccInput)
      bcc = parseAddressListInput(bccInput)
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Check the email addresses."
      )
      return
    }
    setSaving(true)
    setError(null)
    try {
      await setAccountAutoCopies(getExecutor(), account.id, { cc, bcc })
      await useAccountStore.getState().reload()
      toast.success("Automatic Cc/Bcc saved")
      onOpenChange(false)
    } catch (caught) {
      console.warn("[auto-copies] save failed", caught)
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not save automatic copies."
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open && account !== null} onOpenChange={onOpenChange}>
      {account && (
        <DialogContent className="sm:max-w-md" data-testid="auto-copies-dialog">
          <DialogHeader>
            <DialogTitle>Automatic Cc and Bcc</DialogTitle>
            <DialogDescription>
              Start every new message, reply and forward from{" "}
              <span className="font-medium">{account.email}</span> with these
              recipients copied. They appear as normal Cc/Bcc addresses, so you
              can remove them before sending.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => void handleSave(event)}
            className="grid gap-4"
          >
            <div className="grid gap-1.5">
              <Label htmlFor="auto-copies-cc">Automatic Cc</Label>
              <Input
                id="auto-copies-cc"
                placeholder="colleague@example.com"
                autoComplete="off"
                value={ccInput}
                onChange={(event) => {
                  setCcInput(event.target.value)
                  setError(null)
                }}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="auto-copies-bcc">Automatic Bcc</Label>
              <Input
                id="auto-copies-bcc"
                placeholder="archive@example.com"
                autoComplete="off"
                value={bccInput}
                onChange={(event) => {
                  setBccInput(event.target.value)
                  setError(null)
                }}
              />
              <p className="text-xs text-muted-foreground">
                Separate several addresses with commas. Names work too, like
                Ada &lt;ada@example.com&gt;.
              </p>
            </div>
            {error !== null && (
              <p role="alert" className="text-sm text-destructive">
                {error}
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
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  )
}
