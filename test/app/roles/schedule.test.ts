import { describe, expect, it } from "vitest"
import { memoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import { cleanupSchedule, schedules } from "../../../app/roles/index.ts"
import { createScheduler } from "@pure-fp-backend/framework/runtime"

describe("the cleanup schedule", () => {
  it("is the only schedule, daily at 03:00 UTC", () => {
    expect(schedules).toEqual([cleanupSchedule])
    expect(cleanupSchedule).toMatchObject({ name: "maintenance.cleanupProcessedRequests", cron: "0 3 * * *", timeZone: "UTC" })
  })

  it("starts one instance per 03:00 UTC tick, with the tick as its input", async () => {
    const store = memoryWorkflowStore()
    const time = { now: Date.UTC(2027, 0, 10, 12, 0, 0) }
    const scheduler = createScheduler({ store, schedules, clock: () => time.now })

    expect(await scheduler.runOnce()).toBe(0)
    time.now = Date.UTC(2027, 0, 11, 2, 59, 59)
    expect(await scheduler.runOnce()).toBe(0)
    time.now = Date.UTC(2027, 0, 11, 3, 0, 5)
    expect(await scheduler.runOnce()).toBe(1)
    expect(await scheduler.runOnce()).toBe(0)

    expect(await store.load("maintenance.cleanupProcessedRequests:2027-01-11T03:00:00.000Z")).toMatchObject({
      instance: {
        name: "maintenance.cleanupProcessedRequests",
        status: "running",
        input: { epochMillis: Date.UTC(2027, 0, 11, 3, 0, 0) },
      },
    })
  })

  it("starts a run for every tick missed during downtime, each with its own logical date", async () => {
    const store = memoryWorkflowStore()
    const time = { now: Date.UTC(2027, 0, 10, 12, 0, 0) }
    const scheduler = createScheduler({ store, schedules, clock: () => time.now })
    await scheduler.runOnce()

    time.now = Date.UTC(2027, 0, 13, 4, 0, 0)
    expect(await scheduler.runOnce()).toBe(3)

    const inputs = await Promise.all(
      [11, 12, 13].map(async (day) => (await store.load(`maintenance.cleanupProcessedRequests:2027-01-${day}T03:00:00.000Z`))?.instance.input),
    )
    expect(inputs).toEqual([11, 12, 13].map((day) => ({ epochMillis: Date.UTC(2027, 0, day, 3, 0, 0) })))
  })
})
