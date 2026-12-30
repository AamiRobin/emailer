import { afterEach, describe, expect, it } from "vitest"

import {
  createTestExecutor,
  type TestExecutor,
} from "@/services/db/__tests__/test-executor"
import {
  getSpellcheckPreference,
  setSpellcheckPreference,
} from "../preferences"

let executor: TestExecutor | null = null

afterEach(() => {
  executor?.close()
  executor = null
})

describe("spellcheck preference", () => {
  it("defaults to on and persists toggles", async () => {
    executor = createTestExecutor()
    expect(await getSpellcheckPreference(executor)).toBe(true)
    await setSpellcheckPreference(executor, false)
    expect(await getSpellcheckPreference(executor)).toBe(false)
    await setSpellcheckPreference(executor, true)
    expect(await getSpellcheckPreference(executor)).toBe(true)
  })
})
