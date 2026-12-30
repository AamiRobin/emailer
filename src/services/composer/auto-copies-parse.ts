import type { EmailAddress } from "../email/types"

/**
 * Pure parsing/formatting for automatic Cc/Bcc address lists. Kept
 * separate from auto-copies.ts (which imports the composer store and its
 * MIME-builder chain) so the settings dialog can import the parser without
 * pulling composer/PGP modules into the settings page graph.
 */

export class AutoCopiesValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AutoCopiesValidationError"
  }
}

const EMAIL_ADDRESS =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/

export function isValidEmailAddress(value: string): boolean {
  return EMAIL_ADDRESS.test(value.trim())
}

/** Split a free-form address list on commas/semicolons/newlines that are
 * outside double quotes and angle brackets, so `"Doe, Jane" <j@x.com>`
 * stays one entry while `a@x.com, b@x.com` splits into two. */
function splitAddressTokens(input: string): string[] {
  const tokens: string[] = []
  let current = ""
  let inQuote = false
  let angleDepth = 0
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!
    if (char === '"' && angleDepth === 0) {
      inQuote = !inQuote
      current += char
      continue
    }
    if (!inQuote) {
      if (char === "<") angleDepth += 1
      else if (char === ">" && angleDepth > 0) angleDepth -= 1
      if (
        angleDepth === 0 &&
        (char === "," || char === ";" || char === "\n" || char === "\r")
      ) {
        tokens.push(current)
        current = ""
        continue
      }
    }
    current += char
  }
  tokens.push(current)
  return tokens
}

/**
 * Parse the dialog's free-form input into validated addresses (deduped
 * case-insensitively). Accepts `email`, `Name <email>`, `"Name" <email>`,
 * comma/semicolon/newline separated. Throws AutoCopiesValidationError
 * naming the first invalid entry.
 */
export function parseAddressListInput(input: string): EmailAddress[] {
  const result: EmailAddress[] = []
  const seen = new Set<string>()
  for (const rawToken of splitAddressTokens(input)) {
    const token = rawToken.trim()
    if (!token) continue
    let name: string | undefined
    let email: string
    const angled = /^(.*?)\s*<([^<>]*)>\s*$/.exec(token)
    if (angled) {
      const rawName = (angled[1] ?? "").trim()
      if (rawName.startsWith('"') && rawName.endsWith('"') && rawName.length >= 2) {
        name = rawName.slice(1, -1).replace(/\\"/g, '"').trim() || undefined
      } else {
        name = rawName || undefined
      }
      email = (angled[2] ?? "").trim()
    } else {
      email = token
    }
    if (!isValidEmailAddress(email)) {
      throw new AutoCopiesValidationError(
        `"${token}" is not a valid email address.`
      )
    }
    const key = email.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ ...(name ? { name } : {}), email })
  }
  return result
}

/** Format stored addresses back into the editable dialog input. */
export function formatAddressListInput(addresses: EmailAddress[]): string {
  return addresses
    .map((address) => {
      if (!address.name) return address.email
      const needsQuote = /[",;<>]/.test(address.name)
      const name = needsQuote
        ? `"${address.name.replace(/"/g, '\\"')}"`
        : address.name
      return `${name} <${address.email}>`
    })
    .join(", ")
}
