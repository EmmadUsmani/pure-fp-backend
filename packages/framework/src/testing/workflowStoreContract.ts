import { randomBytes } from "node:crypto"
import * as fc from "fast-check"
import { beforeEach, describe, expect, it } from "vitest"
import { err, ok, type HistoryEntry } from "../core/index.pure.ts"
import {
  aesGcmCodec,
  type PayloadCodec,
  type QueuedSignal,
  type WorkflowStore,
} from "../runtime/index.ts"

/** A workflow store under test, plus a way to see everything it holds, exactly as it holds it. */
export type WorkflowStoreHarness = {
  readonly store: WorkflowStore
  /** All stored data as one JSON text, for checking that nothing readable is kept when a codec is set. */
  stored(): Promise<string>
}

export type MakeWorkflowStore = (options?: { readonly codec?: PayloadCodec }) => Promise<WorkflowStoreHarness> | WorkflowStoreHarness

const newInstance = { id: "wf-1", name: "demo", version: 1, input: { n: 1 } }
const request = (payload: unknown) => ({ type: "test/Step", payload })
const entry = (path: string): HistoryEntry => ({ path, request: request(path), result: ok(path) })
const take = { type: "framework/AwaitAny", payload: { signals: ["a", "b"] } }

const now = 1_000
const lease = 500

/** The behaviour every implementation of `WorkflowStore` must have; `makeStore` runs before each test. */
export const workflowStoreContract = (makeStore: MakeWorkflowStore): void => {
  const setup = {} as { harness: WorkflowStoreHarness; store: WorkflowStore }
  beforeEach(async () => {
    setup.harness = await makeStore()
    setup.store = setup.harness.store
  })

  const createInstance = async (id = "wf-1") => {
    await setup.store.create({ ...newInstance, id })
  }
  const instanceOf = async (id = "wf-1") => (await setup.store.load(id))?.instance
  const historyOf = async (id = "wf-1") => (await setup.store.load(id))?.history

  /** Takes every accepted signal that is queued, oldest first, appending each one. */
  const drain = async (id: string, accepted: readonly string[], from = 0): Promise<readonly QueuedSignal[]> => {
    const taken = await setup.store.appendSignal(id, take, String(from), accepted, from)
    return taken.ok ? [taken.value, ...(await drain(id, accepted, from + 1))] : []
  }

  describe("create and load", () => {
    it("creates a running instance with an empty history, in its first run", async () => {
      expect(await setup.store.create(newInstance)).toEqual({ created: true })
      expect(await setup.store.load("wf-1")).toEqual({
        instance: { ...newInstance, status: "running", runNumber: 1 },
        history: [],
      })
    })

    it("remembers the parent", async () => {
      await setup.store.create({ ...newInstance, parentId: "parent-1" })
      expect(await instanceOf()).toMatchObject({ parentId: "parent-1" })
    })

    it("is idempotent by id: a second create changes nothing", async () => {
      await createInstance()
      await setup.store.append("wf-1", entry("0"), 0)
      expect(await setup.store.create({ ...newInstance, name: "other", input: "changed" })).toEqual({ created: false })
      expect(await setup.store.load("wf-1")).toEqual({
        instance: { ...newInstance, status: "running", runNumber: 1 },
        history: [entry("0")],
      })
    })

    it("loads nothing for an unknown id", async () => {
      expect(await setup.store.load("missing")).toBeUndefined()
    })

    it("keeps structured inputs, including null, as they were", async () => {
      const input = { list: [1, "two", { three: null }], flag: false }
      await setup.store.create({ ...newInstance, input })
      await setup.store.create({ ...newInstance, id: "wf-null", input: null })
      expect((await instanceOf())?.input).toEqual(input)
      expect((await instanceOf("wf-null"))?.input).toBeNull()
    })
  })

  describe("append", () => {
    it("appends entries in order", async () => {
      await createInstance()
      expect(await setup.store.append("wf-1", entry("0"), 0)).toEqual(ok(undefined))
      expect(await setup.store.append("wf-1", entry("1"), 1)).toEqual(ok(undefined))
      expect(await historyOf()).toEqual([entry("0"), entry("1")])
    })

    it.each([
      ["behind", 0],
      ["ahead", 3],
    ])("reports a HistoryConflict, and records nothing, when the length is %s", async (_name, expectedLength) => {
      await createInstance()
      await setup.store.append("wf-1", entry("0"), 0)
      await setup.store.append("wf-1", entry("1"), 1)
      expect(await setup.store.append("wf-1", entry("2"), expectedLength)).toEqual(err({ tag: "HistoryConflict" }))
      expect(await historyOf()).toEqual([entry("0"), entry("1")])
    })

    it("reports a HistoryConflict for an unknown id", async () => {
      expect(await setup.store.append("missing", entry("0"), 0)).toEqual(err({ tag: "HistoryConflict" }))
    })

    it("lets exactly one of several concurrent appends at the same length win", async () => {
      await createInstance()
      await setup.store.append("wf-1", entry("0"), 0)
      const outcomes = await Promise.all([1, 2, 3, 4].map((n) => setup.store.append("wf-1", { ...entry("1"), result: ok(n) }, 1)))
      expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1)
      expect(await historyOf()).toHaveLength(2)
    })

    it("keeps each instance's history separate", async () => {
      await createInstance()
      await createInstance("wf-2")
      await setup.store.append("wf-1", entry("0"), 0)
      expect(await historyOf("wf-2")).toEqual([])
    })
  })

  describe("setStatus", () => {
    it("replaces status, waiting, output and error, keeping the identity fields", async () => {
      await createInstance()
      await setup.store.setStatus("wf-1", { status: "waiting", waiting: { kind: "timer", wakeAtEpochMillis: 10 } })
      expect(await instanceOf()).toEqual({
        ...newInstance,
        runNumber: 1,
        status: "waiting",
        waiting: { kind: "timer", wakeAtEpochMillis: 10 },
      })
      await setup.store.setStatus("wf-1", { status: "completed", output: 42 })
      expect(await instanceOf()).toEqual({ ...newInstance, runNumber: 1, status: "completed", output: 42 })
      await setup.store.setStatus("wf-1", { status: "failed", error: "boom" })
      expect(await instanceOf()).toEqual({ ...newInstance, runNumber: 1, status: "failed", error: "boom" })
    })

    it("tells an output of null from no output", async () => {
      await createInstance()
      await setup.store.setStatus("wf-1", { status: "completed", output: null })
      expect(await instanceOf()).toHaveProperty("output", null)
      await setup.store.setStatus("wf-1", { status: "completed" })
      expect(await instanceOf()).not.toHaveProperty("output")
    })

    it("ignores an unknown id", async () => {
      await expect(setup.store.setStatus("missing", { status: "failed", error: "x" })).resolves.toBeUndefined()
    })
  })

  describe("signals", () => {
    it("hands signals out in arrival order, appending each as the result of the request", async () => {
      await createInstance()
      await setup.store.deliverSignal("wf-1", "a", 1)
      await setup.store.deliverSignal("wf-1", "a", { two: 2 })
      expect(await setup.store.appendSignal("wf-1", take, "0", ["a"], 0)).toEqual(ok({ signal: "a", payload: 1 }))
      expect(await setup.store.appendSignal("wf-1", take, "1", ["a"], 1)).toEqual(ok({ signal: "a", payload: { two: 2 } }))
      expect(await setup.store.appendSignal("wf-1", take, "2", ["a"], 2)).toEqual(err({ tag: "NoSignal" }))
      expect(await historyOf()).toEqual([
        { path: "0", request: take, result: ok({ signal: "a", payload: 1 }) },
        { path: "1", request: take, result: ok({ signal: "a", payload: { two: 2 } }) },
      ])
    })

    it("skips queued signals the caller does not accept and leaves them queued", async () => {
      await createInstance()
      await setup.store.deliverSignal("wf-1", "noise", "n")
      await setup.store.deliverSignal("wf-1", "b", "first b")
      expect(await drain("wf-1", ["a", "b"])).toEqual([{ signal: "b", payload: "first b" }])
      expect(await drain("wf-1", ["noise"], 1)).toEqual([{ signal: "noise", payload: "n" }])
    })

    it("keeps each instance's queue separate and ignores an unknown id", async () => {
      await createInstance()
      await createInstance("wf-2")
      await setup.store.deliverSignal("wf-2", "a", "for two")
      await setup.store.deliverSignal("missing", "a", "for nobody")
      expect(await drain("wf-1", ["a"])).toEqual([])
      expect(await drain("wf-2", ["a"])).toEqual([{ signal: "a", payload: "for two" }])
      expect(await drain("missing", ["a"])).toEqual([])
    })

    it("answers NoSignal when nothing is accepted", async () => {
      await createInstance()
      await setup.store.deliverSignal("wf-1", "a", 1)
      expect(await setup.store.appendSignal("wf-1", take, "0", [], 0)).toEqual(err({ tag: "NoSignal" }))
    })

    it("takes accepted signals in arrival order and leaves the others in arrival order, for any queue", async () => {
      const signalName = fc.constantFrom("a", "b", "c")
      const counter = { runs: 0 }
      await fc.assert(
        fc.asyncProperty(fc.array(signalName, { maxLength: 8 }), async (names) => {
          const id = `wf-property-${(counter.runs += 1)}`
          await createInstance(id)
          const queued = names.map((signal, payload) => ({ signal, payload }))
          for (const { signal, payload } of queued) await setup.store.deliverSignal(id, signal, payload)

          const taken = await drain(id, ["a", "b"])
          const rest = await drain(id, ["c"], taken.length)
          expect(taken).toEqual(queued.filter(({ signal }) => signal !== "c"))
          expect(rest).toEqual(queued.filter(({ signal }) => signal === "c"))
        }),
        { numRuns: 15 },
      )
    })

    describe("atomically with the history", () => {
      it("consumes the signal only if the entry is appended: a stale length leaves it queued", async () => {
        await createInstance()
        await setup.store.deliverSignal("wf-1", "a", "payload")
        await setup.store.append("wf-1", entry("0"), 0)

        expect(await setup.store.appendSignal("wf-1", take, "0", ["a"], 0)).toEqual(err({ tag: "HistoryConflict" }))
        expect(await setup.store.appendSignal("wf-1", take, "2", ["a"], 2)).toEqual(err({ tag: "HistoryConflict" }))
        expect(await historyOf()).toEqual([entry("0")])

        expect(await setup.store.appendSignal("wf-1", take, "1", ["a"], 1)).toEqual(ok({ signal: "a", payload: "payload" }))
        expect(await historyOf()).toHaveLength(2)
      })

      it("lets exactly one of two concurrent takers win, and loses no signal", async () => {
        await createInstance()
        await setup.store.deliverSignal("wf-1", "a", 1)
        await setup.store.deliverSignal("wf-1", "a", 2)

        const outcomes = await Promise.all([
          setup.store.appendSignal("wf-1", take, "0", ["a"], 0),
          setup.store.appendSignal("wf-1", take, "0", ["a"], 0),
        ])

        expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1)
        expect(await historyOf()).toHaveLength(1)
        const first = (await historyOf())?.[0]?.result
        const taken = (first as { value: QueuedSignal }).value
        expect(await drain("wf-1", ["a"], 1)).toEqual([{ signal: "a", payload: taken.payload === 1 ? 2 : 1 }])
      })
    })
  })

  describe("leases", () => {
    const leased = async (id = "wf-1") => (await instanceOf(id))?.lease

    it("claims a running instance and records who holds it, until when", async () => {
      await createInstance()
      expect(await setup.store.claim("worker-1", now, lease, 10)).toEqual(["wf-1"])
      expect(await leased()).toEqual({ owner: "worker-1", untilEpochMillis: now + lease })
    })

    it("does not hand out an instance whose lease is live, and does once it has run out", async () => {
      await createInstance()
      await setup.store.claim("worker-1", now, lease, 10)
      expect(await setup.store.claim("worker-2", now + lease - 1, lease, 10)).toEqual([])
      expect(await setup.store.claim("worker-2", now + lease, lease, 10)).toEqual(["wf-1"])
      expect(await leased()).toEqual({ owner: "worker-2", untilEpochMillis: now + 2 * lease })
    })

    it("claims at most `limit` instances", async () => {
      for (const id of ["a", "b", "c", "d"]) await createInstance(id)
      const first = await setup.store.claim("worker-1", now, lease, 3)
      expect(first).toHaveLength(3)
      expect(await setup.store.claim("worker-1", now, lease, 3)).toHaveLength(1)
      expect(await setup.store.claim("worker-1", now, lease, 3)).toEqual([])
    })

    describe("only claims instances that need work", () => {
      const waitingOn = async (id: string, waiting: Parameters<WorkflowStore["setStatus"]>[1]["waiting"]) => {
        await createInstance(id)
        await setup.store.setStatus(id, { status: "waiting", ...(waiting === undefined ? {} : { waiting }) })
      }
      const claimed = async (at: number) => [...(await setup.store.claim("worker-1", at, lease, 100))].sort()

      it("claims running instances, not finished ones", async () => {
        await createInstance("running")
        await createInstance("completed")
        await createInstance("failed")
        await setup.store.setStatus("completed", { status: "completed", output: 1 })
        await setup.store.setStatus("failed", { status: "failed", error: "x" })
        expect(await claimed(now)).toEqual(["running"])
      })

      it("claims a timer at its wake time, not before", async () => {
        await waitingOn("timer", { kind: "timer", wakeAtEpochMillis: 2_000 })
        expect(await claimed(1_999)).toEqual([])
        expect(await claimed(2_000)).toEqual(["timer"])
      })

      it("claims a signal wait at its deadline, not before", async () => {
        await waitingOn("deadline", { kind: "signal", signals: ["a"], deadlineEpochMillis: 2_000 })
        expect(await claimed(1_999)).toEqual([])
        expect(await claimed(2_000)).toEqual(["deadline"])
      })

      it("leaves a signal wait without a deadline alone until a signal it waits for is queued", async () => {
        await waitingOn("quiet", { kind: "signal", signals: ["a", "b"] })
        expect(await claimed(10_000)).toEqual([])
        await setup.store.deliverSignal("quiet", "noise", null)
        expect(await claimed(10_000)).toEqual([])
        await setup.store.deliverSignal("quiet", "b", null)
        expect(await claimed(10_000)).toEqual(["quiet"])
      })

      it("does not claim a timer because a signal is queued for it", async () => {
        await waitingOn("timer", { kind: "timer", wakeAtEpochMillis: 5_000 })
        await setup.store.deliverSignal("timer", "a", null)
        expect(await claimed(now)).toEqual([])
      })
    })

    it("never gives the same instance to two concurrent claimers", async () => {
      const ids = Array.from({ length: 12 }, (_, index) => `wf-${index}`)
      for (const id of ids) await createInstance(id)
      const claims = await Promise.all(["w1", "w2", "w3", "w4"].map((owner) => setup.store.claim(owner, now, lease, 12)))
      const all = claims.flat()
      expect(new Set(all).size).toBe(all.length)
      expect([...all].sort()).toEqual([...ids].sort())
    })

    it("renews a lease only for its holder", async () => {
      await createInstance()
      await setup.store.claim("worker-1", now, lease, 10)
      expect(await setup.store.renew("wf-1", "worker-2", now + 100, lease)).toBe(false)
      expect(await setup.store.renew("wf-1", "worker-1", now + 100, lease)).toBe(true)
      expect(await leased()).toEqual({ owner: "worker-1", untilEpochMillis: now + 100 + lease })
      expect(await setup.store.renew("missing", "worker-1", now, lease)).toBe(false)
    })

    it("reports a lost lease: once another worker claimed it, the old holder cannot renew or release it", async () => {
      await createInstance()
      await setup.store.claim("worker-1", now, lease, 10)
      await setup.store.claim("worker-2", now + lease, lease, 10)
      expect(await setup.store.renew("wf-1", "worker-1", now + lease, lease)).toBe(false)
      await setup.store.release("wf-1", "worker-1")
      expect(await leased()).toEqual({ owner: "worker-2", untilEpochMillis: now + 2 * lease })
    })

    it("frees the instance for the next claim when its holder releases it", async () => {
      await createInstance()
      await setup.store.claim("worker-1", now, lease, 10)
      await setup.store.release("wf-1", "worker-1")
      expect(await leased()).toBeUndefined()
      expect(await setup.store.claim("worker-2", now, lease, 10)).toEqual(["wf-1"])
    })
  })

  describe("continueAsNew", () => {
    it("archives the run: history restarts empty and the run number goes up", async () => {
      await createInstance()
      await setup.store.append("wf-1", entry("0"), 0)
      await setup.store.setStatus("wf-1", { status: "waiting", waiting: { kind: "timer", wakeAtEpochMillis: 1 } })

      await setup.store.continueAsNew("wf-1", { input: { n: 2 }, version: 2 })

      expect(await setup.store.load("wf-1")).toEqual({
        instance: { ...newInstance, input: { n: 2 }, version: 2, status: "running", runNumber: 2 },
        history: [],
      })
      expect(await setup.store.append("wf-1", entry("0"), 0)).toEqual(ok(undefined))
      await setup.store.continueAsNew("wf-1", { input: { n: 3 }, version: 2 })
      expect(await instanceOf()).toMatchObject({ runNumber: 3, input: { n: 3 } })
      expect(await historyOf()).toEqual([])
    })

    it("keeps queued signals and the lease, and clears a finished state", async () => {
      await createInstance()
      await setup.store.deliverSignal("wf-1", "a", "queued")
      await setup.store.claim("worker-1", now, lease, 10)
      await setup.store.setStatus("wf-1", { status: "completed", output: "done" })

      await setup.store.continueAsNew("wf-1", { input: null, version: 1 })

      expect(await instanceOf()).toEqual({
        ...newInstance,
        input: null,
        status: "running",
        runNumber: 2,
        lease: { owner: "worker-1", untilEpochMillis: now + lease },
      })
      expect(await drain("wf-1", ["a"])).toEqual([{ signal: "a", payload: "queued" }])
    })

    it("ignores an unknown id", async () => {
      await expect(setup.store.continueAsNew("missing", { input: null, version: 1 })).resolves.toBeUndefined()
    })
  })

  describe("list", () => {
    const pause = () => new Promise((resolve) => setTimeout(resolve, 15))
    const idsOf = (page: { readonly instances: readonly { readonly id: string }[] }) => page.instances.map(({ id }) => id)
    const everything = { limit: 100 }

    /** Pages through the listing, `limit` at a time; fails if a page is longer than `limit` or the paging does not end. */
    const pages = async (query: Omit<Parameters<WorkflowStore["list"]>[0], "limit" | "cursor">, limit: number) => {
      const collected: (readonly string[])[] = []
      const next = async (cursor: string | undefined): Promise<void> => {
        expect(collected.length).toBeLessThan(50)
        const page = await setup.store.list({ ...query, limit, ...(cursor === undefined ? {} : { cursor }) })
        expect(page.instances.length).toBeLessThanOrEqual(limit)
        collected.push(idsOf(page))
        if (page.nextCursor !== undefined) await next(page.nextCursor)
      }
      await next(undefined)
      return collected
    }

    it("lists nothing, and no next page, for an empty store", async () => {
      expect(await setup.store.list(everything)).toEqual({ instances: [] })
    })

    it("summarizes each instance without its payloads", async () => {
      await setup.store.create({ ...newInstance, parentId: "parent-1", input: { secret: "input" } })
      await setup.store.append("wf-1", entry("0"), 0)
      await setup.store.append("wf-1", entry("1"), 1)
      await setup.store.setStatus("wf-1", { status: "waiting", waiting: { kind: "signal", signals: ["a"] }, error: "earlier" })
      const { instances } = await setup.store.list(everything)
      expect(instances).toEqual([
        {
          id: "wf-1",
          name: "demo",
          version: 1,
          status: "waiting",
          runNumber: 1,
          updatedAtEpochMillis: expect.any(Number) as number,
          historyLength: 2,
          waiting: { kind: "signal", signals: ["a"] },
          error: "earlier",
          parentId: "parent-1",
        },
      ])
    })

    it("leaves out the optional fields an instance does not have", async () => {
      await createInstance()
      const [summary] = (await setup.store.list(everything)).instances
      expect(Object.keys(summary ?? {}).sort()).toEqual(["historyLength", "id", "name", "runNumber", "status", "updatedAtEpochMillis", "version"])
    })

    it("counts the history of the current run only", async () => {
      await createInstance()
      await setup.store.append("wf-1", entry("0"), 0)
      await setup.store.continueAsNew("wf-1", { input: null, version: 2 })
      await setup.store.append("wf-1", entry("0"), 0)
      await setup.store.append("wf-1", entry("1"), 1)
      await setup.store.append("wf-1", entry("2"), 2)
      expect((await setup.store.list(everything)).instances[0]).toMatchObject({ runNumber: 2, version: 2, historyLength: 3 })
    })

    it("lists the most recently updated first", async () => {
      await createInstance("old")
      await pause()
      await createInstance("middle")
      await pause()
      await createInstance("new")
      expect(idsOf(await setup.store.list(everything))).toEqual(["new", "middle", "old"])

      await pause()
      await setup.store.setStatus("old", { status: "completed", output: 1 })
      expect(idsOf(await setup.store.list(everything))).toEqual(["old", "new", "middle"])
    })

    it("moves an instance to the front when a worker claims it", async () => {
      await createInstance("first")
      await pause()
      await createInstance("second")
      await pause()
      expect(await setup.store.claim("worker-1", now, lease, 1)).toEqual(["first"])
      expect(idsOf(await setup.store.list(everything))).toEqual(["first", "second"])
    })

    it("moves an instance to the front when it is continued as new", async () => {
      await createInstance("first")
      await pause()
      await createInstance("second")
      await pause()
      await setup.store.continueAsNew("first", { input: null, version: 1 })
      expect(idsOf(await setup.store.list(everything))).toEqual(["first", "second"])
    })

    describe("filters", () => {
      beforeEach(async () => {
        await setup.store.create({ id: "order-1", name: "checkout", version: 1, input: null })
        await setup.store.create({ id: "order-2", name: "checkout", version: 1, input: null })
        await setup.store.create({ id: "job-1", name: "cleanup", version: 1, input: null })
        await setup.store.setStatus("order-2", { status: "failed", error: "boom" })
        await setup.store.setStatus("job-1", { status: "completed", output: null })
      })
      const sorted = async (query: Omit<Parameters<WorkflowStore["list"]>[0], "limit">) =>
        idsOf(await setup.store.list({ ...query, limit: 100 })).sort()

      it("by status", async () => {
        expect(await sorted({ status: "running" })).toEqual(["order-1"])
        expect(await sorted({ status: "failed" })).toEqual(["order-2"])
        expect(await sorted({ status: "waiting" })).toEqual([])
      })

      it("by exact workflow name", async () => {
        expect(await sorted({ name: "checkout" })).toEqual(["order-1", "order-2"])
        expect(await sorted({ name: "check" })).toEqual([])
      })

      it("by id prefix", async () => {
        expect(await sorted({ idPrefix: "order-" })).toEqual(["order-1", "order-2"])
        expect(await sorted({ idPrefix: "order-2" })).toEqual(["order-2"])
        expect(await sorted({ idPrefix: "" })).toEqual(["job-1", "order-1", "order-2"])
        expect(await sorted({ idPrefix: "rder" })).toEqual([])
      })

      it("takes the prefix literally, wildcards and escapes included", async () => {
        await setup.store.create({ id: "100%_done\\", name: "x", version: 1, input: null })
        await setup.store.create({ id: "100 xdone", name: "x", version: 1, input: null })
        expect(await sorted({ idPrefix: "100%_" })).toEqual(["100%_done\\"])
        expect(await sorted({ idPrefix: "100%_done\\" })).toEqual(["100%_done\\"])
        expect(await sorted({ idPrefix: "%" })).toEqual([])
      })

      it("by all of them at once", async () => {
        expect(await sorted({ status: "failed", name: "checkout", idPrefix: "order" })).toEqual(["order-2"])
        expect(await sorted({ status: "failed", name: "cleanup" })).toEqual([])
      })
    })

    describe("paging", () => {
      const ids = Array.from({ length: 7 }, (_, index) => `wf-${index}`)
      beforeEach(async () => {
        for (const id of ids) await createInstance(id)
      })

      it("splits the listing into pages of `limit` and ends with a page that has no cursor", async () => {
        const sizes = (await pages({}, 3)).map((page) => page.length)
        expect(sizes).toEqual([3, 3, 1])
      })

      it("lists every instance exactly once across the pages, in the order of the unpaged listing", async () => {
        const unpaged = idsOf(await setup.store.list(everything))
        expect([...unpaged].sort()).toEqual(ids)
        for (const limit of [1, 2, 3, 7, 8]) expect((await pages({}, limit)).flat()).toEqual(unpaged)
      })

      it("has no next page when the last page is exactly full", async () => {
        const page = await setup.store.list({ limit: 7 })
        expect(page.instances).toHaveLength(7)
        expect(page).not.toHaveProperty("nextCursor")
        expect(await setup.store.list({ limit: 6 })).toHaveProperty("nextCursor")
      })

      it("keeps the filter across pages", async () => {
        await setup.store.setStatus("wf-1", { status: "failed", error: "x" })
        await setup.store.setStatus("wf-4", { status: "failed", error: "x" })
        await setup.store.setStatus("wf-6", { status: "failed", error: "x" })
        const failed = (await pages({ status: "failed" }, 2)).flat()
        expect([...failed].sort()).toEqual(["wf-1", "wf-4", "wf-6"])
      })

      it("resumes after the last instance of the previous page when others changed in between", async () => {
        const first = await setup.store.list({ limit: 3 })
        const seen = idsOf(first)
        await pause()
        await setup.store.setStatus("wf-0", { status: "completed", output: 1 })
        const rest = await setup.store.list({ limit: 100, cursor: first.nextCursor ?? "" })
        expect(rest.instances.length).toBeGreaterThan(0)
        expect(idsOf(rest).filter((id) => seen.includes(id))).toEqual([])
      })

      it("rejects a cursor it did not hand out", async () => {
        await expect(setup.store.list({ limit: 3, cursor: "not-a-cursor" })).rejects.toThrow()
        await expect(setup.store.list({ limit: 3, cursor: Buffer.from("[]").toString("base64url") })).rejects.toThrow()
      })
    })

    it("lists a store that seals its payloads", async () => {
      const sealed = await makeStore({ codec: aesGcmCodec(randomBytes(32)) })
      await sealed.store.create({ ...newInstance, input: { secret: "x" } })
      await sealed.store.setStatus("wf-1", { status: "completed", output: { secret: "y" } })
      expect((await sealed.store.list(everything)).instances).toMatchObject([{ id: "wf-1", name: "demo", status: "completed" }])
    })
  })

  describe("schedules", () => {
    it("has no cursor until the first tick is recorded", async () => {
      expect(await setup.store.scheduleCursor("nightly")).toBeUndefined()
      expect(await setup.store.advanceSchedule("nightly", undefined, 100)).toBe(true)
      expect(await setup.store.scheduleCursor("nightly")).toBe(100)
    })

    it("moves the cursor only from the value it has", async () => {
      await setup.store.advanceSchedule("nightly", undefined, 100)
      expect(await setup.store.advanceSchedule("nightly", undefined, 200)).toBe(false)
      expect(await setup.store.advanceSchedule("nightly", 50, 200)).toBe(false)
      expect(await setup.store.scheduleCursor("nightly")).toBe(100)
      expect(await setup.store.advanceSchedule("nightly", 100, 200)).toBe(true)
      expect(await setup.store.scheduleCursor("nightly")).toBe(200)
    })

    it("keeps each schedule's cursor separate", async () => {
      await setup.store.advanceSchedule("nightly", undefined, 100)
      expect(await setup.store.scheduleCursor("hourly")).toBeUndefined()
    })

    it.each([
      ["first tick", undefined],
      ["a later tick", 100],
    ])("lets exactly one of several concurrent advances from the same cursor win: %s", async (_name, from) => {
      if (from !== undefined) await setup.store.advanceSchedule("nightly", undefined, from)
      const outcomes = await Promise.all([200, 300, 400, 500].map((to) => setup.store.advanceSchedule("nightly", from, to)))
      expect(outcomes.filter(Boolean)).toHaveLength(1)
      expect([200, 300, 400, 500]).toContain(await setup.store.scheduleCursor("nightly"))
    })
  })

  describe("codec", () => {
    const codec = aesGcmCodec(randomBytes(32))
    const secrets = ["secret-input", "secret-request", "secret-result", "secret-signal", "secret-output", "secret-next-input"]
    const [input, requestSecret, resultSecret, signalSecret, output, nextInput] = secrets

    const fill = async (store: WorkflowStore) => {
      await store.create({ ...newInstance, input: { secret: input } })
      await store.append("wf-1", { path: "0", request: request({ secret: requestSecret }), result: ok({ secret: resultSecret }) }, 0)
      await store.deliverSignal("wf-1", "a", { secret: signalSecret })
      await store.setStatus("wf-1", { status: "completed", output: { secret: output } })
      await store.create({ ...newInstance, id: "wf-2" })
      await store.continueAsNew("wf-2", { input: { secret: nextInput }, version: 2 })
    }

    it("stores every payload readable without a codec, so the check below can see a leak", async () => {
      await fill(setup.store)
      const text = await setup.harness.stored()
      expect(secrets.filter((secret) => !text.includes(secret))).toEqual([])
    })

    it("stores nothing readable with one", async () => {
      const sealed = await makeStore({ codec })
      await fill(sealed.store)
      const text = await sealed.stored()
      expect(secrets.filter((secret) => text.includes(secret))).toEqual([])
      expect(text).toContain("wf-1")
    })

    it("gives every value back as it was", async () => {
      const sealed = await makeStore({ codec })
      const { store } = sealed
      await store.create({ ...newInstance, input: { secret: input } })
      await store.append("wf-1", { path: "0", request: request({ secret: requestSecret }), result: ok({ secret: resultSecret }) }, 0)
      await store.deliverSignal("wf-1", "a", { secret: signalSecret })
      await store.setStatus("wf-1", { status: "completed", output: { secret: output } })
      expect(await store.load("wf-1")).toEqual({
        instance: { ...newInstance, input: { secret: input }, status: "completed", output: { secret: output }, runNumber: 1 },
        history: [{ path: "0", request: request({ secret: requestSecret }), result: ok({ secret: resultSecret }) }],
      })
      expect(await store.appendSignal("wf-1", take, "1", ["a"], 1)).toEqual(ok({ signal: "a", payload: { secret: signalSecret } }))
      expect((await store.load("wf-1"))?.history[1]).toEqual({
        path: "1",
        request: take,
        result: ok({ signal: "a", payload: { secret: signalSecret } }),
      })
      await store.continueAsNew("wf-1", { input: { secret: nextInput }, version: 2 })
      expect((await store.load("wf-1"))?.instance).toMatchObject({ input: { secret: nextInput }, version: 2 })
    })

    it("seals a signal's payload when the signal is delivered, and again in the history", async () => {
      const sealed = await makeStore({ codec })
      await sealed.store.create(newInstance)
      await sealed.store.deliverSignal("wf-1", "a", { secret: signalSecret })
      expect(await sealed.stored()).not.toContain(signalSecret)
      await sealed.store.appendSignal("wf-1", take, "0", ["a"], 0)
      expect(await sealed.stored()).not.toContain(signalSecret)
    })
  })
}
