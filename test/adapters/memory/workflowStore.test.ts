import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { memoryWorkflowStore, type MemoryWorkflowStore } from "../../../adapters/memory/index.ts"
import { err, ok } from "../../../core/result.ts"
import type { HistoryEntry } from "../../../core/workflow/index.ts"

const newInstance = { id: "wf-1", name: "demo", version: 1, input: { n: 1 } }
const entry = (path: string): HistoryEntry => ({ path, request: { type: "test/Step", payload: path }, result: ok(path) })

const drain = async (store: MemoryWorkflowStore, accepted: readonly string[]): Promise<readonly unknown[]> => {
  const next = await store.takeSignal("wf-1", accepted)
  return next === undefined ? [] : [next, ...(await drain(store, accepted))]
}

const storeWithInstance = async () => {
  const store = memoryWorkflowStore()
  await store.create(newInstance)
  return store
}

describe("memoryWorkflowStore", () => {
  describe("create and load", () => {
    it("creates a running instance with an empty history", async () => {
      const store = memoryWorkflowStore()
      expect(await store.create(newInstance)).toEqual({ created: true })
      expect(await store.load("wf-1")).toEqual({ instance: { ...newInstance, status: "running" }, history: [] })
    })

    it("is idempotent by id: a second create changes nothing", async () => {
      const store = await storeWithInstance()
      await store.append("wf-1", entry("0"), 0)
      expect(await store.create({ ...newInstance, name: "other", input: "changed" })).toEqual({ created: false })
      expect(await store.load("wf-1")).toEqual({
        instance: { ...newInstance, status: "running" },
        history: [entry("0")],
      })
    })

    it("loads nothing for an unknown id", async () => {
      expect(await memoryWorkflowStore().load("missing")).toBeUndefined()
    })
  })

  describe("append", () => {
    it("appends in order when the expected length matches", async () => {
      const store = await storeWithInstance()
      expect(await store.append("wf-1", entry("0"), 0)).toEqual(ok(undefined))
      expect(await store.append("wf-1", entry("1"), 1)).toEqual(ok(undefined))
      expect((await store.load("wf-1"))?.history).toEqual([entry("0"), entry("1")])
    })

    it("reports a HistoryConflict, leaving the history alone, when the expected length is stale", async () => {
      const store = await storeWithInstance()
      await store.append("wf-1", entry("0"), 0)
      expect(await store.append("wf-1", entry("late"), 0)).toEqual(err({ tag: "HistoryConflict" }))
      expect(await store.append("wf-1", entry("early"), 5)).toEqual(err({ tag: "HistoryConflict" }))
      expect((await store.load("wf-1"))?.history).toEqual([entry("0")])
    })

    it("reports a HistoryConflict for an unknown id", async () => {
      expect(await memoryWorkflowStore().append("missing", entry("0"), 0)).toEqual(err({ tag: "HistoryConflict" }))
    })

    it("failNextAppend rejects exactly one append and records nothing", async () => {
      const store = await storeWithInstance()
      store.failNextAppend()
      await expect(store.append("wf-1", entry("0"), 0)).rejects.toThrow("simulated crash")
      expect((await store.load("wf-1"))?.history).toEqual([])
      expect(await store.append("wf-1", entry("0"), 0)).toEqual(ok(undefined))
    })
  })

  describe("setStatus", () => {
    it("replaces status, waiting, output and error, keeping the identity fields", async () => {
      const store = await storeWithInstance()
      await store.setStatus("wf-1", { status: "waiting", waiting: { kind: "timer", wakeAtEpochMillis: 10 } })
      expect((await store.load("wf-1"))?.instance).toEqual({
        ...newInstance,
        status: "waiting",
        waiting: { kind: "timer", wakeAtEpochMillis: 10 },
      })
      await store.setStatus("wf-1", { status: "completed", output: 42 })
      expect((await store.load("wf-1"))?.instance).toEqual({ ...newInstance, status: "completed", output: 42 })
    })

    it("ignores an unknown id", async () => {
      await expect(memoryWorkflowStore().setStatus("missing", { status: "failed", error: "x" })).resolves.toBeUndefined()
    })
  })

  describe("signals", () => {
    it("hands signals out in arrival order", async () => {
      const store = await storeWithInstance()
      await store.deliverSignal("wf-1", "a", 1)
      await store.deliverSignal("wf-1", "a", 2)
      expect(await store.takeSignal("wf-1", ["a"])).toEqual({ signal: "a", payload: 1 })
      expect(await store.takeSignal("wf-1", ["a"])).toEqual({ signal: "a", payload: 2 })
      expect(await store.takeSignal("wf-1", ["a"])).toBeUndefined()
    })

    it("skips queued signals the caller does not accept and leaves them queued", async () => {
      const store = await storeWithInstance()
      await store.deliverSignal("wf-1", "noise", "n")
      await store.deliverSignal("wf-1", "b", "first b")
      expect(await store.takeSignal("wf-1", ["a", "b"])).toEqual({ signal: "b", payload: "first b" })
      expect(await store.takeSignal("wf-1", ["a", "b"])).toBeUndefined()
      expect(await store.takeSignal("wf-1", ["noise"])).toEqual({ signal: "noise", payload: "n" })
    })

    it("keeps each instance's queue separate", async () => {
      const store = await storeWithInstance()
      await store.create({ ...newInstance, id: "wf-2" })
      await store.deliverSignal("wf-2", "a", "for two")
      expect(await store.takeSignal("wf-1", ["a"])).toBeUndefined()
      expect(await store.takeSignal("wf-2", ["a"])).toEqual({ signal: "a", payload: "for two" })
    })

    it("takes accepted signals in arrival order and leaves the others in arrival order, for any queue", async () => {
      const signalName = fc.constantFrom("a", "b", "c")
      await fc.assert(
        fc.asyncProperty(fc.array(signalName, { maxLength: 12 }), async (names) => {
          const store = await storeWithInstance()
          const queued = names.map((signal, payload) => ({ signal, payload }))
          for (const { signal, payload } of queued) await store.deliverSignal("wf-1", signal, payload)

          const taken = await drain(store, ["a", "b"])
          const rest = await drain(store, ["c"])
          expect(taken).toEqual(queued.filter(({ signal }) => signal !== "c"))
          expect(rest).toEqual(queued.filter(({ signal }) => signal === "c"))
        }),
      )
    })
  })

  describe("dueInstances", () => {
    it("lists waiting instances whose timer or signal deadline has passed", async () => {
      const store = memoryWorkflowStore()
      for (const id of ["timer", "deadline", "no-deadline", "running", "done", "late"]) {
        await store.create({ ...newInstance, id })
      }
      await store.setStatus("timer", { status: "waiting", waiting: { kind: "timer", wakeAtEpochMillis: 100 } })
      await store.setStatus("deadline", {
        status: "waiting",
        waiting: { kind: "signal", signals: ["a"], deadlineEpochMillis: 200 },
      })
      await store.setStatus("no-deadline", { status: "waiting", waiting: { kind: "signal", signals: ["a"] } })
      await store.setStatus("done", { status: "completed", output: null })
      await store.setStatus("late", { status: "waiting", waiting: { kind: "timer", wakeAtEpochMillis: 1_000 } })

      expect(await store.dueInstances(99)).toEqual([])
      expect(await store.dueInstances(100)).toEqual(["timer"])
      expect(await store.dueInstances(250)).toEqual(["timer", "deadline"])
      expect(await store.dueInstances(5_000)).toEqual(["timer", "deadline", "late"])
    })
  })
})
