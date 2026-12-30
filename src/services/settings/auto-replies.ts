import { getAccount, toEmailAccount } from "../db/accounts"
import type { AccountRow } from "../db/accounts"
import type { SqlExecutor } from "../db/executor"
import { getExecutor } from "../db/executor"
import { GmailApiError } from "../email/gmail-api"
import { GraphApiError } from "../email/graph-api"
import type { AutoReplySettings, EmailProvider } from "../email/types"

/**
 * Server-side auto-reply (vacation responder) orchestration for Gmail
 * and Microsoft 365 accounts. IMAP accounts have no portable vacation
 * protocol we can rely on (Sieve/ManageSieve is server-specific), so the
 * service reports them as unsupported and the UI explains why.
 */

export class AutoReplyUnsupportedError extends Error {
  constructor(accountType: string) {
    super(
      `Automatic replies are not available for ${accountType} accounts. ` +
        "Set them in your provider's webmail or configure a Sieve filter on the server."
    )
    this.name = "AutoReplyUnsupportedError"
  }
}

export class AutoReplyValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AutoReplyValidationError"
  }
}

/** The provider's grant cannot read or change mailbox settings (e.g. a
 * Microsoft account authorized before MailboxSettings.ReadWrite was
 * requested). Re-authenticating reconsents with the scope included. */
export class AutoReplyPermissionError extends Error {
  constructor(provider: "gmail" | "microsoft") {
    super(
      provider === "microsoft"
        ? "Microsoft did not allow automatic replies for this account. " +
            "Re-authenticate the account to grant the mailbox-settings " +
            "permission, then try again."
        : "Google did not allow automatic replies for this account. " +
            "Check that the Gmail API is enabled for your OAuth client."
    )
    this.name = "AutoReplyPermissionError"
  }
}

export interface AutoReplyDeps {
  /** Test seam: override provider construction. */
  provider?: EmailProvider
}

export interface LoadedAutoReply {
  settings: AutoReplySettings
  provider: "gmail" | "microsoft"
}

/** Validate and normalize the editable shape before it reaches a provider. */
export function validateAutoReplySettings(
  settings: AutoReplySettings
): AutoReplySettings {
  if (typeof settings.enabled !== "boolean") {
    throw new AutoReplyValidationError("Enabled must be true or false.")
  }
  if (typeof settings.subject !== "string" || typeof settings.body !== "string") {
    throw new AutoReplyValidationError("Subject and message must be text.")
  }
  if (
    settings.audience !== "everyone" &&
    settings.audience !== "contacts" &&
    settings.audience !== "organization"
  ) {
    throw new AutoReplyValidationError("Choose who receives automatic replies.")
  }
  const { startsAt, endsAt } = settings
  for (const value of [startsAt, endsAt]) {
    if (
      value !== null &&
      (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    ) {
      throw new AutoReplyValidationError("The schedule dates are invalid.")
    }
  }
  if ((startsAt === null) !== (endsAt === null)) {
    throw new AutoReplyValidationError(
      "Set both a start and an end time, or leave both empty for no schedule."
    )
  }
  if (startsAt !== null && endsAt !== null && endsAt <= startsAt) {
    throw new AutoReplyValidationError(
      "The end time must be after the start time."
    )
  }
  if (settings.enabled && settings.body.trim() === "") {
    throw new AutoReplyValidationError("Enter the automatic reply message.")
  }
  return {
    enabled: settings.enabled,
    subject: settings.subject,
    body: settings.body,
    startsAt: startsAt === null ? null : Math.floor(startsAt),
    endsAt: endsAt === null ? null : Math.floor(endsAt),
    audience: settings.audience,
  }
}

function supportsAutoReply(
  row: Pick<AccountRow, "type">
): row is Pick<AccountRow, "type"> & { type: "gmail" | "microsoft" } {
  return row.type === "gmail" || row.type === "microsoft"
}

async function resolveProvider(
  executor: SqlExecutor,
  accountId: string,
  deps: AutoReplyDeps
): Promise<{ provider: EmailProvider; type: "gmail" | "microsoft" }> {
  const row = await getAccount(executor, accountId)
  if (!row) {
    throw new Error(`Account ${accountId} not found`)
  }
  if (!supportsAutoReply(row)) {
    throw new AutoReplyUnsupportedError(row.type)
  }
  if (deps.provider) {
    return { provider: deps.provider, type: row.type }
  }
  const account = toEmailAccount(row)
  // Dynamic import keeps the settings page's static graph free of the
  // provider factory → IMAP provider → MIME/PGP chain (the PGP lazy-load
  // guard scans settings-page.tsx's static imports).
  const { getProvider } = await import("../email/provider-factory")
  const provider = getProvider(account, { password: "" })
  if (!provider.getAutoReplySettings || !provider.setAutoReplySettings) {
    throw new AutoReplyUnsupportedError(row.type)
  }
  return { provider, type: row.type }
}

function mapProviderError(error: unknown, type: "gmail" | "microsoft"): never {
  if (
    (error instanceof GraphApiError && error.status === 403) ||
    (error instanceof GmailApiError && error.status === 403)
  ) {
    throw new AutoReplyPermissionError(type)
  }
  throw error
}

/** Read the account's vacation responder from the provider. */
export async function loadAutoReplySettings(
  executor: SqlExecutor,
  accountId: string,
  deps: AutoReplyDeps = {}
): Promise<LoadedAutoReply> {
  const { provider, type } = await resolveProvider(executor, accountId, deps)
  if (!provider.getAutoReplySettings) {
    throw new AutoReplyUnsupportedError(type)
  }
  try {
    const settings = await provider.getAutoReplySettings()
    return { settings, provider: type }
  } catch (error) {
    mapProviderError(error, type)
  }
}

/** Persist the vacation responder on the provider's server. */
export async function saveAutoReplySettings(
  executor: SqlExecutor,
  accountId: string,
  input: AutoReplySettings,
  deps: AutoReplyDeps = {}
): Promise<void> {
  const settings = validateAutoReplySettings(input)
  const { provider, type } = await resolveProvider(executor, accountId, deps)
  if (!provider.setAutoReplySettings) {
    throw new AutoReplyUnsupportedError(type)
  }
  try {
    await provider.setAutoReplySettings(settings)
  } catch (error) {
    mapProviderError(error, type)
  }
}

/** Convenience wrapper using the app's active DB executor. */
export function loadAutoReplySettingsFor(
  accountId: string,
  deps: AutoReplyDeps = {}
): Promise<LoadedAutoReply> {
  return loadAutoReplySettings(getExecutor(), accountId, deps)
}

export function saveAutoReplySettingsFor(
  accountId: string,
  settings: AutoReplySettings,
  deps: AutoReplyDeps = {}
): Promise<void> {
  return saveAutoReplySettings(getExecutor(), accountId, settings, deps)
}
