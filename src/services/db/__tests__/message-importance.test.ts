import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  createAccount,
  createMessage,
  createThread,
} from "../../db/__tests__/fixtures"
import {
  createTestExecutor,
  type TestExecutor,
} from "../../db/__tests__/test-executor"
import {
  getMessage,
  updateMessage,
} from "../messages"
import { getThread, recomputeThreadCaches } from "../threads"

describe("message importance persistence", () => {
  let executor: TestExecutor

  beforeEach(() => {
    executor = createTestExecutor()
  })

  afterEach(() => {
    executor.close()
  })

  it("persists message importance and rolls high importance into the thread cache", async () => {
    const accountId = await createAccount(executor, "gmail")
    const threadId = await createThread(executor, accountId, {
      subject: "Urgent",
    })
    const highId = await createMessage(executor, {
      threadId,
      accountId,
      date: 1_700_000_000,
      subject: "Urgent",
    })
    await updateMessage(executor, highId, { importance: "high" })
    await createMessage(executor, {
      threadId,
      accountId,
      date: 1_700_000_100,
      subject: "Re: Urgent",
    })
    await recomputeThreadCaches(executor, threadId)

    expect((await getMessage(executor, highId))?.importance).toBe("high")
    expect((await getThread(executor, threadId))?.has_high_importance).toBe(1)
  })

  it("keeps the flag clear when only low or normal importance is present", async () => {
    const accountId = await createAccount(executor, "gmail")
    const threadId = await createThread(executor, accountId, {
      subject: "FYI",
    })
    const messageId = await createMessage(executor, {
      threadId,
      accountId,
      date: 1_700_000_000,
      subject: "FYI",
    })
    await updateMessage(executor, messageId, { importance: "low" })
    await recomputeThreadCaches(executor, threadId)

    expect((await getMessage(executor, messageId))?.importance).toBe("low")
    expect((await getThread(executor, threadId))?.has_high_importance).toBe(0)
  })
})
