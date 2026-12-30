import { installGmailFetchStub } from "./gmail-fetch"

/**
 * Mock harness bootstrap (mock dev mode only): every mock module calls
 * installMockHarness() on use. Idempotent — installs the Gmail REST
 * fetch stub once (the visual mock indicator renders inside StatusBar).
 */

let installed = false

export function installMockHarness(): void {
  if (installed) return
  installed = true
  installGmailFetchStub()
  console.info(
    "[mock] mock harness active — database is in-memory fixture data"
  )
}
