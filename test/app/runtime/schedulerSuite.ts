import { describe, expect, it } from "vitest"
import {
  createScheduler,
  createWorker,
  defineSchedule,
  handler,
  type SchedulerOptions,
  type WorkflowStore,
} from "../../../app/runtime/index.ts"
import { ok } from "../../../core/result.ts"
import { call, defineRequest, defineWorkflow } from "../../../core/workflow/index.ts"
import type { MakeStore } from "./workerSuite.ts"

const Report = defineRequest<{ readonly day: string }, never, string>()("test/Report")

type Daily = { readonly day: string; readonly epochMillis: number }

const daily = defineWorkflow({ name: "daily-report" }, function* (input: Daily) {
  const done = yield* call(Report.make({ day: input.day }))
  return done.ok ? done.value : "unavailable"
})

const logicalDate = ({ iso: day, epochMillis }: { readonly iso: string; readonly epochMillis: number }): Daily => ({
  day,
  epochMillis,
})

const everyMinute = defineSchedule({ name: "daily", cron: "* * * * *", workflow: daily, input: logicalDate })

const base = Date.UTC(2026, 0, 1, 12, 0, 30)
const minute = 60_000
const tickAt = (minutes: number) => Date.UTC(2026, 0, 1, 12, minutes, 0)
const idAt = (minutes: number) => `daily:${new Date(tickAt(minutes)).toISOString()}`

const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

const fixture = (store: WorkflowStore) => {
  const time = { now: base }
  const logs: string[] = []
  const scheduler = (more: Partial<SchedulerOptions> = {}) =>
    createScheduler({ store, schedules: [everyMinute], clock: () => time.now, log: (message) => logs.push(message), ...more })
  return { time, logs, scheduler }
}

const exists = async (store: WorkflowStore, id: string) => (await store.load(id)) !== undefined

/** The behaviour of `createScheduler` over any `WorkflowStore`. */
export const schedulerSuite = (makeStore: MakeStore): void => {
  describe("scheduler", () => {
    it("the first pass only sets the cursor to now: nothing before it is backfilled", async () => {
      const store = makeStore()
      const { scheduler, time } = fixture(store)
      const s = scheduler()
      expect(await s.runOnce()).toBe(0)
      expect(await store.scheduleCursor("daily")).toBe(base)

      time.now = base + 29_000
      expect(await s.runOnce()).toBe(0)
      expect(await exists(store, idAt(0))).toBe(false)
    })

    it("starts one instance per tick that came due, with the tick as the logical date, then none again", async () => {
      const store = makeStore()
      const { scheduler, time } = fixture(store)
      const s = scheduler()
      await s.runOnce()

      time.now = base + 3 * minute
      expect(await s.runOnce()).toBe(3)
      const instances = await Promise.all([1, 2, 3].map(async (index) => (await store.load(idAt(index)))?.instance))
      expect(instances.map((instance) => instance && { name: instance.name, version: instance.version, input: instance.input })).toEqual(
        [1, 2, 3].map((index) => ({
          name: "daily-report",
          version: 1,
          input: { day: new Date(tickAt(index)).toISOString(), epochMillis: tickAt(index) },
        })),
      )
      expect(await store.scheduleCursor("daily")).toBe(tickAt(3))

      expect(await s.runOnce()).toBe(0)
      time.now = base + 4 * minute
      expect(await s.runOnce()).toBe(1)
    })

    it("two schedulers at once start each tick exactly once", async () => {
      const store = makeStore()
      const { scheduler, time } = fixture(store)
      const [a, b] = [scheduler(), scheduler()]
      await a.runOnce()
      time.now = base + 3 * minute

      const started = await Promise.all([a.runOnce(), b.runOnce(), a.runOnce(), b.runOnce()])
      expect(started.reduce((sum, count) => sum + count, 0)).toBe(3)
      expect(await Promise.all([1, 2, 3].map((index) => exists(store, idAt(index))))).toEqual([true, true, true])
      expect(await store.scheduleCursor("daily")).toBe(tickAt(3))
    })

    it("starts at most catchUpLimit ticks per pass, logs it, and finishes the rest on the next passes", async () => {
      const store = makeStore()
      const { scheduler, time, logs } = fixture(store)
      const s = scheduler({ catchUpLimit: 2 })
      await s.runOnce()

      time.now = base + 5 * minute
      expect(await s.runOnce()).toBe(2)
      expect(logs.join("\n")).toMatch(/schedule daily: more than 2 ticks are due/)
      expect(await store.scheduleCursor("daily")).toBe(tickAt(2))
      expect(await s.runOnce()).toBe(2)
      expect(await s.runOnce()).toBe(1)
      expect(await s.runOnce()).toBe(0)
      expect(await store.scheduleCursor("daily")).toBe(tickAt(5))
    })

    it("reads the expression in the schedule's zone, UTC unless it says otherwise", async () => {
      const store = makeStore()
      const { scheduler, time } = fixture(store)
      const s = scheduler({
        schedules: [
          defineSchedule({ name: "utc", cron: "0 9 * * *", workflow: daily, input: logicalDate }),
          defineSchedule({ name: "ny", cron: "0 9 * * *", timeZone: "America/New_York", workflow: daily, input: logicalDate }),
        ],
      })
      await s.runOnce()
      time.now = Date.UTC(2026, 0, 2, 10, 0, 0)
      expect(await s.runOnce()).toBe(2)
      expect(await exists(store, "utc:2026-01-02T09:00:00.000Z")).toBe(true)
      expect(await exists(store, "ny:2026-01-01T14:00:00.000Z")).toBe(true)
    })

    it("rejects an invalid expression when it is created, naming the schedule", () => {
      const { scheduler } = fixture(makeStore())
      expect(() => scheduler({ schedules: [{ ...everyMinute, cron: "not a cron" }] })).toThrow(/schedule daily/)
    })

    it("start runs passes in the background until stop", async () => {
      const store = makeStore()
      const { scheduler, time } = fixture(store)
      const s = scheduler({ pollMillis: 5 })
      await s.start()
      await delay(30)
      time.now = base + minute
      const deadline = Date.now() + 5_000
      while (!(await exists(store, idAt(1))) && Date.now() < deadline) await delay(10)
      await s.stop()
      expect(await exists(store, idAt(1))).toBe(true)
    })

    it("hands each tick to a worker as the workflow's logical date", async () => {
      const store = makeStore()
      const { scheduler, time } = fixture(store)
      const reported: string[] = []
      const worker = createWorker({
        workflows: [daily],
        store,
        clock: () => time.now,
        log: () => undefined,
        handlers: handler(Report, async ({ day }) => {
          reported.push(day)
          return ok(`report:${day}`)
        }),
      })
      const s = scheduler()
      await s.runOnce()
      time.now = base + 2 * minute
      await s.runOnce()
      await worker.runOnce()

      const first = new Date(tickAt(1)).toISOString()
      expect(reported.sort()).toEqual([first, new Date(tickAt(2)).toISOString()])
      expect((await store.load(idAt(1)))?.instance).toMatchObject({ status: "completed", output: `report:${first}` })
    })
  })
}
