import { Tracer } from "effect"
import { describe, expect, it } from "vitest"
import { memoryWorkflowStore } from "../../../adapters/memory/index.ts"
import { createDurableRuntime, handler, type Handlers } from "../../../app/runtime/index.ts"
import { createDurableRuntimeTraced } from "../../../app/runtime/durable.ts"
import { err, ok } from "../../../core/result.ts"
import {
  awaitAny,
  call,
  defineRequest,
  defineWorkflow,
  NewId,
  sleep,
  sleepUntil,
  type Workflow,
} from "../../../core/workflow/index.ts"

const Charge = defineRequest<{ readonly amount: number }, never, string>()("test/Charge")
const Notify = defineRequest<{ readonly text: string }>()("test/Notify")

type Fixture = ReturnType<typeof fixture>

/** A runtime over a fresh in-memory store, with a clock the test moves by hand. */
const fixture = (workflows: readonly Workflow<never, unknown>[], handlers: Handlers = {}) => {
  const store = memoryWorkflowStore()
  const time = { now: 0 }
  const runtime = createDurableRuntime({ workflows, store, handlers, clock: () => time.now })
  return { store, time, runtime, workflows, handlers }
}

const historyOf = async ({ store }: Fixture, id: string) => (await store.load(id))?.history

/** Fakes a payment provider that dedups by idempotency key, like a real one. */
const dedupingProvider = () => {
  const attempts: string[] = []
  const applied = new Map<string, number>()
  const handlers = handler(Charge, async ({ amount }, { idempotencyKey }) => {
    attempts.push(idempotencyKey)
    if (!applied.has(idempotencyKey)) applied.set(idempotencyKey, amount)
    return ok(`charge:${idempotencyKey}`)
  })
  return { attempts, applied, handlers }
}

const approval = defineWorkflow(
  { name: "approval" },
  function* (input: { readonly deadlineEpochMillis?: number }) {
    const outcome = yield* awaitAny(
      ["approve", "reject"],
      input.deadlineEpochMillis === undefined ? undefined : { deadlineEpochMillis: input.deadlineEpochMillis },
    )
    if (outcome.ok) return `${outcome.value.signal}:${String(outcome.value.payload)}`
    return outcome.error.tag
  },
)

const withNotify = (handlers: Handlers): Handlers => ({
  ...handlers,
  ...handler(Notify, async () => ok(undefined)),
})

describe("durable runtime", () => {
  describe("signals", () => {
    it("parks waiting for a signal, then a signal resumes it to completed with the payload", async () => {
      const { runtime, store } = fixture([approval])
      const started = await runtime.start(approval, {}, { workflowId: "wf" })
      expect(started).toMatchObject({ status: "waiting", waiting: { kind: "signal", signals: ["approve", "reject"] } })
      expect(started?.waiting).not.toHaveProperty("deadlineEpochMillis")

      const resumed = await runtime.signal("wf", "reject", "too risky")
      expect(resumed).toMatchObject({ status: "completed", output: "reject:too risky" })
      expect((await store.load("wf"))?.history).toEqual([
        {
          path: "0",
          request: { type: "framework/AwaitAny", payload: { signals: ["approve", "reject"] } },
          result: ok({ signal: "reject", payload: "too risky" }),
        },
      ])
    })

    it("parks with the deadline, and tick before it leaves the instance waiting", async () => {
      const { runtime, store } = fixture([approval])
      const started = await runtime.start(approval, { deadlineEpochMillis: 1_000 }, { workflowId: "wf" })
      expect(started).toMatchObject({ status: "waiting", waiting: { kind: "signal", deadlineEpochMillis: 1_000 } })

      expect(await runtime.tick(999)).toEqual([])
      expect((await store.load("wf"))?.instance.status).toBe("waiting")
    })

    it("takes the Timeout path when tick passes the deadline", async () => {
      const { runtime, store } = fixture([approval])
      await runtime.start(approval, { deadlineEpochMillis: 1_000 }, { workflowId: "wf" })

      expect(await runtime.tick(1_000)).toEqual(["wf"])
      expect((await store.load("wf"))?.instance).toMatchObject({ status: "completed", output: "Timeout" })
      expect((await store.load("wf"))?.history[0]?.result).toEqual(err({ tag: "Timeout" }))
    })

    it("prefers a queued signal over an expired deadline", async () => {
      const { runtime, time } = fixture([approval])
      await runtime.start(approval, { deadlineEpochMillis: 1_000 }, { workflowId: "wf" })
      time.now = 5_000
      const resumed = await runtime.signal("wf", "approve", "late but first")
      expect(resumed).toMatchObject({ status: "completed", output: "approve:late but first" })
    })

    it("consumes signals that arrived before the workflow waited, in arrival order", async () => {
      const handshake = defineWorkflow({ name: "handshake" }, function* () {
        yield* awaitAny(["go"])
        const first = yield* awaitAny(["ping"])
        const second = yield* awaitAny(["ping"])
        return [first, second].map((outcome) => (outcome.ok ? outcome.value.payload : "missing"))
      })
      const { runtime, store } = fixture([handshake])
      await runtime.start(handshake, undefined, { workflowId: "wf" })
      await runtime.signal("wf", "ping", 1)
      await runtime.signal("wf", "noise", "unrelated")
      await runtime.signal("wf", "ping", 2)
      expect((await store.load("wf"))?.instance.status).toBe("waiting")

      const finished = await runtime.signal("wf", "go", null)
      expect(finished).toMatchObject({ status: "completed", output: [1, 2] })
    })

    it("leaves an unrelated signal queued", async () => {
      const { runtime, store } = fixture([approval])
      await runtime.start(approval, {}, { workflowId: "wf" })
      const stillWaiting = await runtime.signal("wf", "noise", "unrelated")
      expect(stillWaiting).toMatchObject({ status: "waiting" })
      const request = { type: "test/Take", payload: null }
      expect(await store.appendSignal("wf", request, "0", ["noise"], 0)).toEqual(
        ok({ signal: "noise", payload: "unrelated" }),
      )
    })

    it("resolves an unknown id to undefined", async () => {
      const { runtime } = fixture([approval])
      expect(await runtime.signal("missing", "approve", null)).toBeUndefined()
      expect(await runtime.advance("missing")).toBeUndefined()
    })
  })

  describe("timers", () => {
    const delayed = defineWorkflow({ name: "delayed" }, function* () {
      yield* sleepUntil(5_000)
      return yield* call(Notify.make({ text: "woke" }))
    })

    it("parks as a timer, and tick after the wake time resumes it", async () => {
      const notified: string[] = []
      const { runtime, store } = fixture(
        [delayed],
        handler(Notify, async ({ text }) => {
          notified.push(text)
          return ok(undefined)
        }),
      )
      const parked = await runtime.start(delayed, undefined, { workflowId: "wf" })
      expect(parked).toMatchObject({ status: "waiting", waiting: { kind: "timer", wakeAtEpochMillis: 5_000 } })

      expect(await runtime.tick(4_999)).toEqual([])
      expect(notified).toEqual([])

      expect(await runtime.tick(5_000)).toEqual(["wf"])
      expect((await store.load("wf"))?.instance.status).toBe("completed")
      expect(notified).toEqual(["woke"])
      expect((await store.load("wf"))?.history.map(({ path }) => path)).toEqual(["0", "1"])
    })

    it("sleeps relative to the recorded Now, so a later clock does not move the wake time", async () => {
      const napper = defineWorkflow({ name: "napper" }, function* () {
        return yield* sleep(1_000)
      })
      const { runtime, store, time } = fixture([napper])
      time.now = 100
      const parked = await runtime.start(napper, undefined, { workflowId: "wf" })
      expect(parked).toMatchObject({ status: "waiting", waiting: { kind: "timer", wakeAtEpochMillis: 1_100 } })

      time.now = 900
      expect(await runtime.advance("wf")).toMatchObject({ waiting: { wakeAtEpochMillis: 1_100 } })
      expect((await store.load("wf"))?.history[0]?.result).toEqual(ok({ epochMillis: 100 }))
    })

    it("tick resumes a running instance, but not one another worker holds a live lease on", async () => {
      const napper = defineWorkflow({ name: "napper" }, function* () {
        return yield* sleep(1_000)
      })
      const { runtime, store } = fixture([napper])
      await store.create({ id: "wf", name: "napper", version: 1, input: undefined })
      await store.claim("other-worker", 0, 10_000, 1)

      expect(await runtime.tick(5_000)).toEqual([])
      expect(await runtime.tick(10_000)).toEqual(["wf"])
      expect((await store.load("wf"))?.instance).toMatchObject({ status: "completed" })
      expect((await store.load("wf"))?.instance.lease).toBeUndefined()
    })

    it("tick uses its own time for Now and for due steps", async () => {
      const napper = defineWorkflow({ name: "napper" }, function* () {
        return yield* sleep(1_000)
      })
      const { runtime } = fixture([napper])
      await runtime.start(napper, undefined, { workflowId: "wf" })
      expect(await runtime.tick(1_000)).toEqual(["wf"])
      expect(await runtime.tick(1_000)).toEqual([])
    })
  })

  describe("crash between doing a step and recording it", () => {
    const checkout = defineWorkflow({ name: "checkout" }, function* (amount: number) {
      const charge = yield* call(Charge.make({ amount }))
      yield* call(Notify.make({ text: "paid" }))
      return charge.ok ? charge.value : "unavailable"
    })

    it("re-runs the step with the same idempotency key, so the provider applies it once", async () => {
      const provider = dedupingProvider()
      const { runtime, store } = fixture([checkout], withNotify(provider.handlers))
      store.failNextAppend()

      const crashed = await runtime.start(checkout, 500, { workflowId: "wf" })
      expect(crashed).toMatchObject({ status: "running" })
      expect(provider.attempts).toEqual(["wf/0"])
      expect((await store.load("wf"))?.history).toEqual([])

      const finished = await runtime.advance("wf")
      expect(finished).toMatchObject({ status: "completed", output: "charge:wf/0" })
      expect(provider.attempts).toEqual(["wf/0", "wf/0"])
      expect([...provider.applied]).toEqual([["wf/0", 500]])
      expect((await store.load("wf"))?.history.map(({ path }) => path)).toEqual(["0", "1"])
    })

    it("also recovers when the crash hits a later step, keeping the steps already recorded", async () => {
      const provider = dedupingProvider()
      const { runtime, store } = fixture([checkout], withNotify(provider.handlers))
      const crashOnce = { armed: true }
      const crashingNotify = handler(Notify, async () => {
        if (crashOnce.armed) {
          crashOnce.armed = false
          store.failNextAppend()
        }
        return ok(undefined)
      })
      const crashing = createDurableRuntime({
        workflows: [checkout],
        store,
        handlers: { ...provider.handlers, ...crashingNotify },
      })

      expect(await crashing.start(checkout, 500, { workflowId: "wf" })).toMatchObject({ status: "running" })
      expect((await store.load("wf"))?.history.map(({ path }) => path)).toEqual(["0"])

      expect(await runtime.advance("wf")).toMatchObject({ status: "completed", output: "charge:wf/0" })
      expect(provider.attempts).toEqual(["wf/0"])
      expect((await store.load("wf"))?.history.map(({ path }) => path)).toEqual(["0", "1"])
    })

    it("stays consistent when two advances race on the same instance", async () => {
      const provider = dedupingProvider()
      const { runtime, store } = fixture([checkout], withNotify(provider.handlers))
      await store.create({ id: "wf", name: "checkout", version: 1, input: 500 })
      const [first, second] = await Promise.all([runtime.advance("wf"), runtime.advance("wf")])

      expect((await store.load("wf"))?.history.map(({ path }) => path)).toEqual(["0", "1"])
      expect([first, second].some((instance) => instance?.status === "completed")).toBe(true)
      expect([...provider.applied]).toEqual([["wf/0", 500]])
    })
  })

  describe("non-determinism", () => {
    const original = defineWorkflow({ name: "evolving" }, function* () {
      yield* call(Charge.make({ amount: 1 }))
      yield* awaitAny(["go"])
      yield* call(Charge.make({ amount: 2 }))
    })
    const changed = defineWorkflow({ name: "evolving" }, function* () {
      yield* call(Charge.make({ amount: 999 }))
      yield* awaitAny(["go"])
    })

    it("fails the instance and leaves its history untouched when the code no longer matches", async () => {
      const provider = dedupingProvider()
      const before = fixture([original], provider.handlers)
      await before.runtime.start(original, undefined, { workflowId: "wf" })
      const recorded = await historyOf(before, "wf")
      expect(recorded).toHaveLength(1)

      const after = createDurableRuntime({ workflows: [changed], store: before.store, handlers: provider.handlers })
      const failed = await after.signal("wf", "go", null)

      expect(failed?.status).toBe("failed")
      expect(failed?.error).toMatch(/non-determinism at step 0.*recorded test\/Charge/)
      expect(await historyOf(before, "wf")).toEqual(recorded)
      expect(provider.attempts).toEqual(["wf/0"])
    })

    it("fails when the history is longer than the workflow now runs", async () => {
      const provider = dedupingProvider()
      const longer = defineWorkflow({ name: "shrinking" }, function* () {
        yield* call(Charge.make({ amount: 1 }))
        yield* call(Charge.make({ amount: 2 }))
        yield* awaitAny(["go"])
      })
      const shorter = defineWorkflow({ name: "shrinking" }, function* () {
        yield* call(Charge.make({ amount: 1 }))
      })
      const before = fixture([longer], provider.handlers)
      await before.runtime.start(longer, undefined, { workflowId: "wf" })
      const recorded = await historyOf(before, "wf")
      expect(recorded).toHaveLength(2)

      const after = createDurableRuntime({ workflows: [shorter], store: before.store, handlers: provider.handlers })
      const failed = await after.advance("wf")
      expect(failed).toMatchObject({ status: "failed" })
      expect(failed?.error).toMatch(/longer than the workflow at step 1/)
      expect(await historyOf(before, "wf")).toEqual(recorded)
    })
  })

  describe("start and failures", () => {
    it("does not duplicate work when the same id is started twice", async () => {
      const provider = dedupingProvider()
      const checkout = defineWorkflow({ name: "once" }, function* () {
        return yield* call(Charge.make({ amount: 1 }))
      })
      const { runtime, store } = fixture([checkout], provider.handlers)
      const first = await runtime.start(checkout, undefined, { workflowId: "wf" })
      const second = await runtime.start(checkout, undefined, { workflowId: "wf" })

      expect(first).toMatchObject({ status: "completed" })
      expect(second).toEqual(first)
      expect(provider.attempts).toEqual(["wf/0"])
      expect((await store.load("wf"))?.history).toHaveLength(1)
    })

    it("starting an existing parked id just advances it", async () => {
      const { runtime } = fixture([approval])
      await runtime.start(approval, {}, { workflowId: "wf" })
      await runtime.signal("wf", "approve", "ok")
      expect(await runtime.start(approval, {}, { workflowId: "wf" })).toMatchObject({ status: "completed" })
    })

    it("fails an instance whose workflow name is not registered", async () => {
      const { runtime } = fixture([])
      expect(await runtime.start(approval, {}, { workflowId: "wf" })).toMatchObject({
        status: "failed",
        error: "unknown workflow approval",
      })
    })

    it("fails an instance whose workflow body throws", async () => {
      const broken = defineWorkflow({ name: "broken" }, function* () {
        yield* call(Charge.make({ amount: 1 }))
        throw new Error("bug in the workflow")
      })
      const { runtime } = fixture([broken], dedupingProvider().handlers)
      expect(await runtime.start(broken, undefined, { workflowId: "wf" })).toMatchObject({
        status: "failed",
        error: "workflow threw: bug in the workflow",
      })
    })

    it("keeps a finished instance finished when advanced again", async () => {
      const provider = dedupingProvider()
      const once = defineWorkflow({ name: "once" }, function* () {
        return yield* call(Charge.make({ amount: 1 }))
      })
      const { runtime } = fixture([once], provider.handlers)
      const done = await runtime.start(once, undefined, { workflowId: "wf" })
      expect(await runtime.advance("wf")).toEqual(done)
      expect(provider.attempts).toEqual(["wf/0"])
    })
  })

  describe("recorded built-ins", () => {
    it("records Now and NewId in the history, so a replay sees the same values", async () => {
      const stamp = defineWorkflow({ name: "stamp" }, function* () {
        const id = yield* call(NewId.make())
        yield* awaitAny(["go"])
        return id
      })
      const { runtime, store, time } = fixture([stamp])
      time.now = 42
      const parked = await runtime.start(stamp, undefined, { workflowId: "wf" })
      const recordedId = (await store.load("wf"))?.history[0]?.result
      expect(recordedId).toMatchObject({ ok: true })

      time.now = 99
      const done = await runtime.signal("wf", "go", null)
      expect(parked?.status).toBe("waiting")
      expect(done).toMatchObject({ status: "completed", output: recordedId })
    })
  })

  it("traces each advance as a workflow span with its requests beneath", async () => {
    const spans: Tracer.NativeSpan[] = []
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options)
        spans.push(span)
        return span
      },
    })
    const traced = defineWorkflow({ name: "traced", version: 3 }, function* () {
      yield* call(Charge.make({ amount: 1 }))
      yield* awaitAny(["go"])
    })
    const provider = dedupingProvider()
    const runtime = createDurableRuntimeTraced(
      { workflows: [traced], store: memoryWorkflowStore(), handlers: provider.handlers },
      tracer,
    )
    await runtime.start(traced, undefined, { workflowId: "wf" })
    await runtime.signal("wf", "go", null)

    expect(spans.map((span) => span.name)).toEqual(["workflow traced", "request test/Charge", "workflow traced"])
    const [first, charge] = spans
    expect(Object.fromEntries(first?.attributes ?? [])).toEqual({
      "workflow.id": "wf",
      "workflow.name": "traced",
      "workflow.version": 3,
    })
    expect(charge?.parent._tag === "Some" && charge.parent.value === first).toBe(true)
  })
})
