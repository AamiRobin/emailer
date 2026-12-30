/** Shared datetime-local converters for the auto-reply schedule fields. */

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

/** Unix seconds → the datetime-local input's local wall-clock string. */
export function unixToLocalInput(seconds: number | null): string {
  if (seconds === null) return ""
  const date = new Date(seconds * 1000)
  if (Number.isNaN(date.getTime())) return ""
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  )
}

/** datetime-local value → unix seconds (null when empty/invalid). */
export function localInputToUnix(value: string): number | null {
  if (!value) return null
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}
