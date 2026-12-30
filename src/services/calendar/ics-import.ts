import { open as openFileDialog } from "@tauri-apps/plugin-dialog"
import { readTextFile } from "@tauri-apps/plugin-fs"

/**
 * Calendar .ics import picker: ask for one .ics file, then read its UTF-8
 * text for IcsPreviewDialog (which parses, previews and writes the chosen
 * event into a connected calendar source). A dismissed picker returns null
 * without reading anything.
 */

export interface IcsImportDeps {
  /** File picker; default plugin-dialog open() with an .ics filter. */
  open?: () => Promise<string | null>
  /** Text reader for the picked absolute path; default plugin-fs. */
  readTextFile?: (absolutePath: string) => Promise<string>
}

async function defaultOpen(): Promise<string | null> {
  const selected = await openFileDialog({
    multiple: false,
    directory: false,
    filters: [{ name: "iCalendar", extensions: ["ics"] }],
  })
  return typeof selected === "string" ? selected : null
}

export async function pickIcsFile(
  deps: IcsImportDeps = {}
): Promise<string | null> {
  const path = await (deps.open ?? defaultOpen)()
  if (!path) return null
  const read =
    deps.readTextFile ??
    ((absolutePath: string) => readTextFile(absolutePath))
  return read(path)
}
