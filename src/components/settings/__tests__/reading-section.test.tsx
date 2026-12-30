import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"

import type { SqlExecutor } from "@/services/db/executor"

/**
 * Reading settings section tests (task 1.4 + parity round 4):
 * - mark-as-read timing (immediate / 2s / 5s / never) round-trips through
 *   the real preferences service and mirrors the legacy boolean;
 * - the allowed-senders list loads from image_allowlist and revokes rows.
 */

const executorHolder = vi.hoisted(() => ({
  current: null as SqlExecutor | null,
}))

vi.mock("@/services/db/executor", () => ({
  getExecutor: () => {
    const executor = executorHolder.current
    if (!executor) throw new Error("test executor not set")
    return executor
  },
  placeholders: (count: number, firstIndex = 1): string =>
    Array.from({ length: count }, (_, index) => `$${index + firstIndex}`).join(
      ", "
    ),
}))

import {
  createTestExecutor,
  type TestExecutor,
} from "@/services/db/__tests__/test-executor"
import {
  allowSender,
  listAllowedSenders,
} from "@/services/db/image-allowlist"
import {
  getMarkReadOnOpen,
  getMarkReadTiming,
  setMarkReadTimingPreference,
} from "@/services/settings/preferences"
import { DEFAULT_VIEW, useUiStore } from "@/stores/ui-store"
import { ReadingSection } from "../reading-section"

function chooseOption(option: HTMLElement): void {
  fireEvent.pointerDown(option)
  fireEvent.click(option)
}

async function openTimingOptions(): Promise<HTMLElement> {
  fireEvent.click(
    screen.getByRole("combobox", { name: "Mark as read on open" })
  )
  const listbox = (await screen.findAllByRole("listbox")).at(-1)
  if (!listbox) throw new Error("select listbox did not open")
  return listbox
}

describe("ReadingSection", () => {
  let executor: TestExecutor

  beforeEach(() => {
    useUiStore.setState({
      view: DEFAULT_VIEW,
      readingPane: "right",
    })
    executor = createTestExecutor()
    executorHolder.current = executor
  })

  afterEach(() => {
    cleanup()
    executorHolder.current = null
    executor.close()
  })

  it("defaults to immediate and reflects a persisted timing", async () => {
    render(<ReadingSection />)
    const select = screen.getByRole("combobox", {
      name: "Mark as read on open",
    })
    await waitFor(() => {
      expect(select.textContent).toContain("Immediately")
    })

    cleanup()
    await setMarkReadTimingPreference(executor, "5s")
    render(<ReadingSection />)
    const persisted = screen.getByRole("combobox", {
      name: "Mark as read on open",
    })
    await waitFor(() => {
      expect(persisted.textContent).toContain("After 5 seconds")
    })
  })

  it("persists the picked timing and mirrors the legacy boolean", async () => {
    render(<ReadingSection />)
    const options = await openTimingOptions()
    chooseOption(within(options).getByRole("option", { name: "Never" }))
    await waitFor(async () => {
      expect(await getMarkReadTiming(executor)).toBe("never")
    })
    expect(await getMarkReadOnOpen(executor)).toBe(false)

    const again = await openTimingOptions()
    chooseOption(
      within(again).getByRole("option", { name: "After 2 seconds" })
    )
    await waitFor(async () => {
      expect(await getMarkReadTiming(executor)).toBe("2s")
    })
    expect(await getMarkReadOnOpen(executor)).toBe(true)
  })

  it("lists allowed senders and revokes one", async () => {
    await executor.execute(
      "INSERT INTO accounts (id, type, email) VALUES ($1, 'imap', $2)",
      ["acc-1", "me@example.com"]
    )
    await allowSender(executor, "acc-1", "News@Example.com")

    render(<ReadingSection />)
    expect(await screen.findByText("news@example.com")).toBeTruthy()
    expect(screen.getByText("me@example.com")).toBeTruthy()

    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove news@example.com from me@example.com",
      })
    )
    await waitFor(() => {
      expect(screen.queryByText("news@example.com")).toBeNull()
    })
    expect(await listAllowedSenders(executor)).toEqual([])
  })
})
