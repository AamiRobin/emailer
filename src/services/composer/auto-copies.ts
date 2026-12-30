import type { EmailAddress } from "../email/types"
import { useAccountStore } from "@/stores/account-store"
import { useComposerStore } from "@/stores/composer-store"

/**
 * Per-account automatic Cc/Bcc copies (Settings → Accounts → Auto Cc/Bcc).
 * The account store carries the parsed defaults; fresh composer drafts
 * merge them after their own prefill (new, reply, reply-all, forward,
 * compose-to-contact, mailto), visible and removable before sending.
 * Resumed drafts keep the Cc/Bcc they saved (no re-merge).
 *
 * The pure parser/formatter lives in ./auto-copies-parse so the settings
 * dialog can import it without pulling the composer/PGP module graph in.
 */

export {
  AutoCopiesValidationError,
  formatAddressListInput,
  isValidEmailAddress,
  parseAddressListInput,
} from "./auto-copies-parse"

/**
 * Merge the account's automatic copies into the currently open composer
 * draft. Best-effort and synchronous: accounts load at startup, so the
 * lookup normally succeeds; a missing account or empty config is a no-op.
 */
export function applyAutoCopiesToComposer(accountId: string | null): void {
  if (!accountId) return
  const account = useAccountStore
    .getState()
    .accounts.find((candidate) => candidate.id === accountId)
  if (!account) return
  const usable = (
    addresses: EmailAddress[]
  ): { name?: string; email: string }[] => {
    const result: { name?: string; email: string }[] = []
    for (const address of addresses) {
      const email = address.email?.trim() ?? ""
      if (!email) continue
      result.push({
        ...(address.name?.trim() ? { name: address.name.trim() } : {}),
        email,
      })
    }
    return result
  }
  const cc = usable(account.autoCc ?? [])
  const bcc = usable(account.autoBcc ?? [])
  if (cc.length === 0 && bcc.length === 0) return
  useComposerStore.getState().addAutoCopies(cc, bcc)
}
