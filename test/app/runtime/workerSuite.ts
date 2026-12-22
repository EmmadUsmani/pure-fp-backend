import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  createWorker,
  handler,
  type Handlers,
  type WorkerOptions,
  type WorkflowStore,
} from "../../../app/runtime/index.ts"
import { err, ok } from "../../../core/result.ts"
import {
  All,
  all,
  awaitAny,
  awaitChild,
  call,
  continueAsNew,
  defineRequest,
  defineWorkflow,
  Now,
  patched,
  sleepUntil,
  startChild,
  type Workflow,
} from "../../../core/workflow/index.ts"

export type MakeStore = () => WorkflowStore

const Charge = defineRequest<{ readonly amount: number }, never, string>()("test/Charge")
const Risky = defineRequest<{ readonly n: number }, { readonly tag: "Declined" }, string>()("test/Risky")

const startTime = 1_000_000
const leaseMillis = 1_000

const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

const fixture = (store: WorkflowStore, replayEveryStep: boolean) => {
  const time = { now: startTime }
  const logs: string[] = []
  const worker = (workflows: readonly Workflow[], handlers: Handlers = {}, extra: Partial<WorkerOptions> = {}) =>
    createWorker({
      workflows,
      store,
      handlers,
      clock: () => time.now,
      leaseMillis,
      replayEveryStep,
      log: (message) => logs.push(message),
      ...extra,
    })
  return { store, time, logs, worker }
}

/** Runs `runOnce` until nothing is left to claim; resolves to how many instances it advanced in all. */
const settle = async (...workers: readonly { runOnce(): Promise<number> }[]): Promise<number> => {
  const advanced = await Promise.all(workers.map((worker) => worker.runOnce()))
  const total = advanced.reduce((sum, count) => sum + count, 0)
  return total === 0 ? 0 : total + (await settle(...workers))
}

/** A payment provider that dedups by idempotency key, like a real one. */
const dedupingProvider = (latencyMillis = 0) => {
  const attempts: string[] = []
  const applied = new Map<string, number>()
  const handlers = handler(Charge, async ({ amount }, { idempotencyKey }) => {
    if (latencyMillis > 0) await delay(latencyMillis)
    attempts.push(idempotencyKey)
    if (!applied.has(idempotencyKey)) applied.set(idempotencyKey, amount)
    return ok(`charge:${amount}`)
  })
  return { attempts, applied, handlers }
}

/** The same body, counting how many times a generator is built from it. */
const counting = <I, O>(workflow: Workflow<I, O>) => {
  const built = { count: 0 }
  const counted = {
    ...workflow,
    body: function* (input: I) {
      built.count += 1
      return yield* workflow.body(input)
    },
  }
  return { built, workflow: counted }
}

const historyOf = async (store: WorkflowStore, id: string) => (await store.load(id))?.history
const instanceOf = async (store: WorkflowStore, id: string) => (await store.load(id))?.instance
const pathsOf = async (store: WorkflowStore, id: string) => (await historyOf(store, id))?.map(({ path }) => path)

/** A store that behaves like `store` until its worker "dies": every `append` after the first `survive` throws and nothing is released. */
const dyingStore = (store: WorkflowStore, survive: number): WorkflowStore => {
  const appends = { count: 0 }
  return {
    ...store,
    append: async (id, entry, expectedLength) => {
      appends.count += 1
      if (appends.count > survive) throw new Error("worker died")
      return store.append(id, entry, expectedLength)
    },
    release: async () => undefined,
  }
}

const checkout = defineWorkflow({ name: "checkout" }, function* (amount: number) {
  yield* call(Charge.make({ amount }))
  yield* call(Charge.make({ amount: amount + 1 }))
  const last = yield* call(Charge.make({ amount: amount + 2 }))
  return last.ok ? last.value : "unavailable"
})

const approval = defineWorkflow({ name: "approval" }, function* (input: { readonly deadlineEpochMillis?: number }) {
  const outcome = yield* awaitAny(
    ["approve", "reject"],
    input.deadlineEpochMillis === undefined ? undefined : { deadlineEpochMillis: input.deadlineEpochMillis },
  )
  return outcome.ok ? `${outcome.value.signal}:${String(outcome.value.payload)}` : outcome.error.tag
})

const scripted = defineWorkflow({ name: "scripted" }, function* (steps: number) {
  const declined = [] as boolean[]
  for (let index = 0; index < steps; index += 1) declined.push(!(yield* call(Risky.make({ n: index }))).ok)
  const stamp = yield* call(Now.make())
  const [first, second] = yield* all([call(Risky.make({ n: 10 })), call(Risky.make({ n: 11 }))])
  return { declined, stamp: stamp.ok ? stamp.value.epochMillis : 0, pair: [first.ok, second.ok] }
})

const riskyHandlers = (answers: readonly boolean[]): Handlers =>
  handler(Risky, async ({ n }) => (answers[n % answers.length] === true ? ok(`risky:${n}`) : err({ tag: "Declined" as const })))

/** The behaviour of `createWorker` over any `WorkflowStore`, run once with the live generator kept and once replaying before every step. */
export const workerSuite = (makeStore: MakeStore): void => {
  describe.each([
    ["sticky", false],
    ["replay every step", true],
  ])("worker (%s)", (_mode, replayEveryStep) => {
    const setup = () => fixture(makeStore(), replayEveryStep)

    describe("advancing", () => {
      it("startWorkflow only creates the instance; runOnce runs it to completion and releases it", async () => {
        const { store, worker } = setup()
        const provider = dedupingProvider()
        const w = worker([checkout], provider.handlers)
        await w.startWorkflow(checkout, 10, { workflowId: "wf" })
        await w.startWorkflow(checkout, 10, { workflowId: "wf" })
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "running" })
        expect(provider.attempts).toEqual([])

        expect(await w.runOnce()).toBe(1)
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "completed", output: "charge:12" })
        expect((await instanceOf(store, "wf"))?.lease).toBeUndefined()
        expect(await pathsOf(store, "wf")).toEqual(["0", "1", "2"])
        expect(provider.attempts).toEqual(["wf/0", "wf/1", "wf/2"])
        expect(await w.runOnce()).toBe(0)
      })

      it("builds the workflow once per lease when sticky, and once per step when replaying", async () => {
        const { store, worker } = setup()
        const { built, workflow } = counting(checkout)
        const w = worker([workflow], dedupingProvider().handlers)
        await w.startWorkflow(workflow, 1, { workflowId: "wf" })
        await w.runOnce()
        const recorded = (await historyOf(store, "wf"))?.length
        expect(recorded).toBe(3)
        expect(built.count).toBe(replayEveryStep ? 4 : 1)
      })

      it("sticky and replaying runs record the same history and output for the same script", async () => {
        const store = makeStore()
        const modes = [false, true].map((mode) => ({ mode, ...fixture(store, mode) }))
        const runs = { count: 0 }
        await fc.assert(
          fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }), fc.integer({ min: 0, max: 4 }), async (answers, steps) => {
            runs.count += 1
            // One after the other: workers on one store would claim each other's instances.
            const loaded = []
            for (const { mode, worker } of modes) {
              const counted = counting(scripted)
              const w = worker([counted.workflow], riskyHandlers(answers))
              const id = `scripted-${runs.count}-${mode ? "replay" : "sticky"}`
              await w.startWorkflow(counted.workflow, steps, { workflowId: id })
              await settle(w)
              loaded.push({ ...(await store.load(id)), built: counted.built.count })
            }
            const [sticky, replaying] = loaded
            expect(sticky?.history).toEqual(replaying?.history)
            expect(sticky?.instance).toMatchObject({ status: "completed" })
            expect(sticky?.instance?.output).toEqual(replaying?.instance?.output)
            expect(sticky?.built).toBe(1)
            expect(replaying?.built).toBe((replaying?.history?.length ?? 0) + 1)
          }),
          { numRuns: 12 },
        )
      })
    })

    describe("crashes and leases", () => {
      it("a second worker finishes from the history a dead one left, and the effect is applied once", async () => {
        const { store, time, worker } = setup()
        const provider = dedupingProvider()
        const dying = worker([checkout], provider.handlers, { store: dyingStore(store, 1) })
        const survivor = worker([checkout], provider.handlers)
        await dying.startWorkflow(checkout, 10, { workflowId: "wf" })

        expect(await dying.runOnce()).toBe(0)
        expect(await pathsOf(store, "wf")).toEqual(["0"])
        expect((await instanceOf(store, "wf"))?.lease).toBeDefined()

        expect(await survivor.runOnce()).toBe(0)
        time.now += leaseMillis
        expect(await survivor.runOnce()).toBe(1)

        expect(await instanceOf(store, "wf")).toMatchObject({ status: "completed", output: "charge:12" })
        expect(await pathsOf(store, "wf")).toEqual(["0", "1", "2"])
        expect(provider.attempts).toEqual(["wf/0", "wf/1", "wf/1", "wf/2"])
        expect([...provider.applied]).toEqual([["wf/0", 10], ["wf/1", 11], ["wf/2", 12]])
      })

      it("resumes an instance whose worker died after consuming the signal it waited for", async () => {
        const { store, time, worker } = setup()
        const provider = dedupingProvider()
        const gated = defineWorkflow({ name: "gated" }, function* () {
          const go = yield* awaitAny(["go"])
          const charged = yield* call(Charge.make({ amount: 5 }))
          return go.ok && charged.ok ? charged.value : "nothing"
        })
        const dying = worker([gated], provider.handlers, { store: dyingStore(store, 0) })
        const survivor = worker([gated], provider.handlers)
        await survivor.startWorkflow(gated, undefined, { workflowId: "wf" })
        await survivor.runOnce()
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "waiting" })

        await survivor.signal("wf", "go", null)
        await dying.runOnce()
        expect(await pathsOf(store, "wf")).toEqual(["0"])
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "running" })

        time.now += leaseMillis
        expect(await survivor.runOnce()).toBe(1)
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "completed", output: "charge:5" })
        expect(provider.applied.size).toBe(1)
      })

      it("keeps the lease while a step runs longer than the lease, so nobody else takes the instance", async () => {
        const { store, worker } = setup()
        const gate = Promise.withResolvers<void>()
        const slow = handler(Charge, async () => {
          await gate.promise
          return ok("slow")
        })
        const real = { clock: Date.now, leaseMillis: 90 }
        const owner = worker([checkout], slow, real)
        const rival = worker([checkout], slow, real)
        await owner.startWorkflow(checkout, 1, { workflowId: "wf" })

        const running = owner.runOnce()
        await delay(250)
        expect(await rival.runOnce()).toBe(0)
        gate.resolve()
        expect(await running).toBe(1)
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "completed" })
      })

      it("never advances one instance from two workers at once: every step is recorded and applied once", async () => {
        const { store, time, worker } = setup()
        const runs = { count: 0 }
        await fc.assert(
          fc.asyncProperty(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 1, max: 3 }), async (count, batch) => {
            runs.count += 1
            const provider = dedupingProvider(1)
            const a = worker([checkout], provider.handlers, { owner: "a", batch })
            const b = worker([checkout], provider.handlers, { owner: "b", batch })
            const ids = Array.from({ length: count }, (_, index) => `race-${runs.count}-${index}`)
            for (const id of ids) await a.startWorkflow(checkout, 1, { workflowId: id })
            time.now += 1

            await settle(a, b)

            for (const id of ids) {
              expect(await instanceOf(store, id)).toMatchObject({ status: "completed" })
              expect(await pathsOf(store, id)).toEqual(["0", "1", "2"])
            }
            expect(provider.attempts).toHaveLength(count * 3)
            expect(new Set(provider.attempts).size).toBe(count * 3)
          }),
          { numRuns: 8 },
        )
      })
    })

    describe("signals, timers and deadlines", () => {
      it("parks for a signal, then consumes it atomically and completes with the payload", async () => {
        const { store, worker } = setup()
        const w = worker([approval])
        await w.startWorkflow(approval, {}, { workflowId: "wf" })
        expect(await w.runOnce()).toBe(1)
        expect(await instanceOf(store, "wf")).toMatchObject({
          status: "waiting",
          waiting: { kind: "signal", signals: ["approve", "reject"] },
        })
        expect((await instanceOf(store, "wf"))?.lease).toBeUndefined()
        expect(await w.runOnce()).toBe(0)

        await w.signal("wf", "reject", "too risky")
        expect(await w.runOnce()).toBe(1)
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "completed", output: "reject:too risky" })
        expect(await historyOf(store, "wf")).toEqual([
          {
            path: "0",
            request: { type: "framework/AwaitAny", payload: { signals: ["approve", "reject"] } },
            result: ok({ signal: "reject", payload: "too risky" }),
          },
        ])
      })

      it("consumes signals that arrived early, in arrival order, each once", async () => {
        const { store, worker } = setup()
        const handshake = defineWorkflow({ name: "handshake" }, function* () {
          yield* awaitAny(["go"])
          const first = yield* awaitAny(["ping"])
          const second = yield* awaitAny(["ping"])
          return [first, second].map((outcome) => (outcome.ok ? outcome.value.payload : "missing"))
        })
        const w = worker([handshake])
        await w.startWorkflow(handshake, undefined, { workflowId: "wf" })
        await w.runOnce()
        await w.signal("wf", "ping", 1)
        await w.signal("wf", "ping", 2)
        expect(await w.runOnce()).toBe(0)
        await w.signal("wf", "go", null)
        await settle(w)
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "completed", output: [1, 2] })
      })

      it("parks a timer, stays parked until its time, then resumes on a later runOnce", async () => {
        const { store, time, worker } = setup()
        const provider = dedupingProvider()
        const delayed = defineWorkflow({ name: "delayed" }, function* () {
          yield* sleepUntil(startTime + 5_000)
          return yield* call(Charge.make({ amount: 1 }))
        })
        const w = worker([delayed], provider.handlers)
        await w.startWorkflow(delayed, undefined, { workflowId: "wf" })
        await w.runOnce()
        expect(await instanceOf(store, "wf")).toMatchObject({
          status: "waiting",
          waiting: { kind: "timer", wakeAtEpochMillis: startTime + 5_000 },
        })

        time.now = startTime + 4_999
        expect(await w.runOnce()).toBe(0)
        time.now = startTime + 5_000
        expect(await w.runOnce()).toBe(1)
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "completed", output: ok("charge:1") })
        expect(provider.attempts).toEqual(["wf/1"])
      })

      it("answers Timeout once the deadline passes, and prefers a queued signal over an expired deadline", async () => {
        const { store, time, worker } = setup()
        const w = worker([approval])
        await w.startWorkflow(approval, { deadlineEpochMillis: startTime + 1_000 }, { workflowId: "late" })
        await w.startWorkflow(approval, { deadlineEpochMillis: startTime + 1_000 }, { workflowId: "signalled" })
        await w.runOnce()
        expect(await instanceOf(store, "late")).toMatchObject({
          status: "waiting",
          waiting: { kind: "signal", deadlineEpochMillis: startTime + 1_000 },
        })

        time.now = startTime + 999
        expect(await w.runOnce()).toBe(0)
        time.now = startTime + 5_000
        await w.signal("signalled", "approve", "just in time")
        await settle(w)
        expect(await instanceOf(store, "late")).toMatchObject({ status: "completed", output: "Timeout" })
        expect((await historyOf(store, "late"))?.[0]?.result).toEqual(err({ tag: "Timeout" }))
        expect(await instanceOf(store, "signalled")).toMatchObject({ output: "approve:just in time" })
      })
    })

    describe("child workflows", () => {
      const child = defineWorkflow({ name: "child" }, function* (n: number) {
        yield* call(Charge.make({ amount: n }))
        return n * 2
      })
      const parent = defineWorkflow({ name: "parent" }, function* () {
        const first = yield* startChild(child, 1)
        const second = yield* startChild(child, 2)
        if (!first.ok || !second.ok) return "unavailable"
        const firstOutput = yield* awaitChild(first.value)
        const secondOutput = yield* awaitChild(second.value)
        return [firstOutput, secondOutput]
      })

      it("starts two children and awaits both through completion signals", async () => {
        const { store, worker } = setup()
        const provider = dedupingProvider()
        const w = worker([parent, child], provider.handlers)
        await w.startWorkflow(parent, undefined, { workflowId: "p" })
        await settle(w)

        expect(await instanceOf(store, "p")).toMatchObject({ status: "completed", output: [ok(2), ok(4)] })
        expect(await instanceOf(store, "p/0")).toMatchObject({ status: "completed", output: 2, parentId: "p", name: "child" })
        expect(await instanceOf(store, "p/1")).toMatchObject({ status: "completed", output: 4, parentId: "p" })
        expect((await historyOf(store, "p"))?.slice(0, 2).map(({ result }) => result)).toEqual([
          ok({ childId: "p/0" }),
          ok({ childId: "p/1" }),
        ])
        expect([...provider.applied.keys()].sort()).toEqual(["p/0/0", "p/1/0"])
      })

      it("tells the parent a failing child failed", async () => {
        const { store, worker } = setup()
        const exploding = defineWorkflow({ name: "child" }, function* (input: number) {
          yield* call(Charge.make({ amount: input }))
          throw new Error("boom")
        })
        const w = worker([parent, exploding], dedupingProvider().handlers)
        await w.startWorkflow(parent, undefined, { workflowId: "p" })
        await settle(w)

        expect(await instanceOf(store, "p/0")).toMatchObject({ status: "failed", error: "workflow threw: boom" })
        expect(await instanceOf(store, "p")).toMatchObject({
          status: "completed",
          output: [err({ tag: "ChildFailed", error: "workflow threw: boom" }), err({ tag: "ChildFailed", error: "workflow threw: boom" })],
        })
      })

      it("starting the same child twice (a crash after creating it) leaves one child that runs once", async () => {
        const { store, time, worker } = setup()
        const provider = dedupingProvider()
        const dying = worker([parent, child], provider.handlers, { store: dyingStore(store, 0) })
        const survivor = worker([parent, child], provider.handlers)
        await dying.startWorkflow(parent, undefined, { workflowId: "p" })
        await dying.runOnce()
        expect(await pathsOf(store, "p")).toEqual([])
        expect(await instanceOf(store, "p/0")).toMatchObject({ status: "running", parentId: "p" })

        time.now += leaseMillis
        await settle(survivor)
        expect(await instanceOf(store, "p")).toMatchObject({ status: "completed", output: [ok(2), ok(4)] })
        expect(provider.attempts.filter((key) => key.startsWith("p/0/"))).toEqual(["p/0/0"])
      })

      it("answers a child whose workflow is not registered here as Unavailable", async () => {
        const { store, worker } = setup()
        const w = worker([parent])
        await w.startWorkflow(parent, undefined, { workflowId: "p" })
        await settle(w)
        expect(await instanceOf(store, "p")).toMatchObject({ status: "completed", output: "unavailable" })
        expect(await instanceOf(store, "p/0")).toBeUndefined()
      })
    })

    describe("continueAsNew", () => {
      type Counter = { readonly done: number; readonly total: number; readonly every: number }
      const counter = defineWorkflow({ name: "counter" }, function* (input: Counter) {
        const progress = { done: input.done }
        while (progress.done < input.total && progress.done - input.done < input.every) {
          yield* call(Charge.make({ amount: progress.done }))
          progress.done += 1
        }
        if (progress.done < input.total) return yield* continueAsNew({ ...input, done: progress.done })
        return progress.done
      })

      it("continues every N steps: right output, bounded history per run, step keys never reused across runs", async () => {
        const { store, worker } = setup()
        const keys: string[] = []
        const longest = { length: 0 }
        const observing = handler(Charge, async (_payload, { idempotencyKey, workflowId }) => {
          keys.push(idempotencyKey)
          longest.length = Math.max(longest.length, (await historyOf(store, workflowId.split("/r")[0] ?? workflowId))?.length ?? 0)
          return ok("charged")
        })
        const w = worker([counter], observing)
        await w.startWorkflow(counter, { done: 0, total: 10, every: 3 }, { workflowId: "c" })
        await settle(w)

        expect(await instanceOf(store, "c")).toMatchObject({ status: "completed", output: 10, runNumber: 4 })
        expect(longest.length).toBeLessThanOrEqual(3)
        expect((await historyOf(store, "c"))?.length).toBe(1)
        expect(keys).toHaveLength(10)
        expect(new Set(keys).size).toBe(10)
        expect(keys.slice(0, 4)).toEqual(["c/0", "c/1", "c/2", "c/r2/0"])
      })
    })

    describe("versions", () => {
      const v1 = defineWorkflow({ name: "report", version: 1 }, function* () {
        const go = yield* awaitAny(["go"])
        return go.ok ? "v1" : "?"
      })
      const v2 = defineWorkflow({ name: "report", version: 2 }, function* () {
        const go = yield* awaitAny(["go"])
        return go.ok ? "v2" : "?"
      })

      it("keeps a v1 instance on v1 when v2 is registered, and starts new instances on the version it is given", async () => {
        const { store, worker } = setup()
        const old = worker([v1])
        await old.startWorkflow(v1, undefined, { workflowId: "old" })
        await old.runOnce()

        const both = worker([v1, v2])
        await both.startWorkflow(v2, undefined, { workflowId: "new" })
        await both.signal("old", "go", null)
        await both.signal("new", "go", null)
        await settle(both)

        expect(await instanceOf(store, "old")).toMatchObject({ version: 1, status: "completed", output: "v1" })
        expect(await instanceOf(store, "new")).toMatchObject({ version: 2, status: "completed", output: "v2" })
      })

      it("leaves an instance alone, releasing its lease, when this worker does not have its version", async () => {
        const { store, logs, worker } = setup()
        const old = worker([v1])
        await old.startWorkflow(v1, undefined, { workflowId: "old" })
        await old.runOnce()
        await old.signal("old", "go", null)
        const before = await store.load("old")

        const newer = worker([v2])
        expect(await newer.runOnce()).toBe(0)
        expect(await store.load("old")).toEqual(before)
        expect(logs.join("\n")).toMatch(/leaving old: no report version 1 registered here/)

        expect(await old.runOnce()).toBe(1)
        expect(await instanceOf(store, "old")).toMatchObject({ status: "completed", output: "v1" })
      })

      it("replays a history recorded before a patch cleanly, and records the patch for new instances", async () => {
        const { store, worker } = setup()
        const before = defineWorkflow({ name: "audit" }, function* () {
          yield* call(Charge.make({ amount: 1 }))
          yield* awaitAny(["first"])
          yield* awaitAny(["second"])
          return "done"
        })
        const after = defineWorkflow({ name: "audit" }, function* () {
          yield* call(Charge.make({ amount: 1 }))
          const extra = yield* patched("extra-check")
          yield* awaitAny(["first"])
          yield* awaitAny(["second"])
          return extra ? "patched" : "legacy"
        })
        const provider = dedupingProvider()
        const oldWorker = worker([before], provider.handlers)
        await oldWorker.startWorkflow(before, undefined, { workflowId: "old" })
        await oldWorker.runOnce()
        await oldWorker.signal("old", "first", null)
        await oldWorker.runOnce()
        const recorded = await historyOf(store, "old")
        expect(recorded).toHaveLength(2)

        const newWorker = worker([after], provider.handlers)
        await newWorker.startWorkflow(after, undefined, { workflowId: "fresh" })
        await newWorker.runOnce()
        await newWorker.signal("old", "second", null)
        await newWorker.signal("fresh", "first", null)
        await newWorker.signal("fresh", "second", null)
        await settle(newWorker)

        expect(await instanceOf(store, "old")).toMatchObject({ status: "completed", output: "legacy" })
        expect((await historyOf(store, "old"))?.slice(0, 2)).toEqual(recorded)
        expect(await instanceOf(store, "fresh")).toMatchObject({ status: "completed", output: "patched" })
        expect((await historyOf(store, "fresh"))?.[1]).toMatchObject({ request: { type: "framework/Patched" }, result: true })
      })

      it("fails an instance whose history no longer matches its code, leaving the history untouched", async () => {
        const { store, worker } = setup()
        const original = defineWorkflow({ name: "evolving" }, function* () {
          yield* call(Charge.make({ amount: 1 }))
          yield* awaitAny(["go"])
        })
        const changed = defineWorkflow({ name: "evolving" }, function* () {
          yield* call(Charge.make({ amount: 999 }))
          yield* awaitAny(["go"])
        })
        const provider = dedupingProvider()
        const first = worker([original], provider.handlers)
        await first.startWorkflow(original, undefined, { workflowId: "wf" })
        await first.runOnce()
        const recorded = await historyOf(store, "wf")

        const second = worker([changed], provider.handlers)
        await second.signal("wf", "go", null)
        await second.runOnce()
        const failed = await instanceOf(store, "wf")
        expect(failed).toMatchObject({ status: "failed" })
        expect(failed?.error).toMatch(/non-determinism at step 0.*recorded test\/Charge/)
        expect(await historyOf(store, "wf")).toEqual(recorded)
        expect(failed?.lease).toBeUndefined()
        expect(provider.attempts).toEqual(["wf/0"])
      })
    })

    describe("waits inside all", () => {
      it("answers a sleep, an await, and a child start inside all as Unavailable, and runs the rest", async () => {
        const { store, worker } = setup()
        const child = defineWorkflow({ name: "child" }, function* () {
          yield* call(Charge.make({ amount: 0 }))
          return 1
        })
        const mixed = defineWorkflow({ name: "mixed" }, function* () {
          const results = yield* all([
            call(Charge.make({ amount: 1 })),
            sleepUntil(startTime + 60_000),
            awaitAny(["never"]),
            startChild(child, undefined),
          ])
          return results.map((result) => (result.ok ? "ok" : result.error))
        })
        const w = worker([mixed, child], dedupingProvider().handlers)
        await w.startWorkflow(mixed, undefined, { workflowId: "m" })
        await settle(w)

        const unavailable = (requestType: string): unknown => expect.objectContaining({ tag: "Unavailable", requestType })
        expect(await instanceOf(store, "m")).toMatchObject({
          status: "completed",
          output: [
            "ok",
            unavailable("framework/SleepUntil"),
            unavailable("framework/AwaitAny"),
            unavailable("framework/StartChild"),
          ],
        })
        expect(await instanceOf(store, "m/0")).toBeUndefined()
        const [step] = (await historyOf(store, "m")) ?? []
        expect(step?.request.type).toBe(All.type)
      })
    })

    describe("running in the background", () => {
      it("start polls for work and stop waits for it to finish", async () => {
        const { store, worker } = setup()
        const w = worker([checkout], dedupingProvider().handlers, { pollMillis: 5 })
        await w.start()
        await w.start()
        await w.startWorkflow(checkout, 1, { workflowId: "wf" })
        const deadline = Date.now() + 5_000
        while ((await instanceOf(store, "wf"))?.status !== "completed" && Date.now() < deadline) await delay(10)
        await w.stop()
        expect(await instanceOf(store, "wf")).toMatchObject({ status: "completed" })
        expect((await instanceOf(store, "wf"))?.lease).toBeUndefined()
      })
    })
  })
}
