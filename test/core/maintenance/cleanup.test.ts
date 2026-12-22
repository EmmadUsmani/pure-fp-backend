import { describe, expect, it } from "vitest"
import { CleanupProcessedRequests, cleanupProcessedRequests } from "../../../core/maintenance/index.ts"
import { ok } from "../../../core/result.ts"
import { drive } from "../../../core/workflow/index.ts"

const day = 24 * 60 * 60 * 1_000

describe("maintenance.cleanupProcessedRequests", () => {
  it("is a durable workflow, so a cron tick that crashes resumes instead of starting over", () => {
    expect(cleanupProcessedRequests.durability).toBe("durable")
  })

  it("asks to delete everything older than seven days before the logical tick, and nothing else", () => {
    const tick = Date.UTC(2027, 0, 10, 3, 0, 0)
    const { history, output } = drive(cleanupProcessedRequests, { epochMillis: tick }, () => ok(42))

    expect(history.map((entry) => entry.request)).toEqual([
      CleanupProcessedRequests.make({ olderThanEpochMillis: Date.UTC(2027, 0, 3, 3, 0, 0) }),
    ])
    expect(history[0]?.request).toEqual(CleanupProcessedRequests.make({ olderThanEpochMillis: tick - 7 * day }))
    expect(output).toEqual({ ok: true, value: 42 })
  })

  it("depends only on the tick: a catch-up run for an older tick cleans up as of that date", () => {
    const older = Date.UTC(2026, 11, 25, 3, 0, 0)
    const { history } = drive(cleanupProcessedRequests, { epochMillis: older }, () => ok(0))
    expect(history[0]?.request.payload).toEqual({ olderThanEpochMillis: Date.UTC(2026, 11, 18, 3, 0, 0) })
  })
})
