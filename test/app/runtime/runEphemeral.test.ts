import { Tracer } from "effect"
import { describe, expect, it } from "vitest"
import { combineHandlers, defaultPolicy, handler, runEphemeral, type HandlerContext } from "../../../app/runtime/index.ts"
import { runEphemeralTraced } from "../../../app/runtime/runEphemeral.ts"
import { err, ok } from "../../../core/result.ts"
import { call, defineRequest, defineWorkflow, NewId, Now, type Request } from "../../../core/workflow/index.ts"

const Double = defineRequest<{ readonly n: number }, never, number>()("test/Double")
const Divide = defineRequest<{ readonly by: number }, "DivideByZero", number>()("test/Divide")
const Orphan = defineRequest<void, never, string>()("test/Orphan")

const doubleHandler = handler(Double, async ({ n }) => ok(n * 2))
const fast = { baseDelayMillis: 1, timeoutMillis: 30 }

const doubleTwice = defineWorkflow({ name: "doubleTwice" }, function* (n: number) {
  const first = yield* call(Double.make({ n }))
  if (!first.ok) return -1
  const second = yield* call(Double.make({ n: first.value }))
  return second.ok ? second.value : -1
})

const callOnce = (request: Request) =>
  defineWorkflow({ name: "callOnce" }, function* () {
    return yield* call(request)
  })

describe("runEphemeral", () => {
  it("runs a workflow to its output and records every step by index", async () => {
    const result = await runEphemeral(doubleTwice, 3, { handlers: doubleHandler })
    expect(result).toEqual({
      ok: true,
      output: 12,
      history: [
        { path: "0", request: Double.make({ n: 3 }), result: ok(6) },
        { path: "1", request: Double.make({ n: 6 }), result: ok(12) },
      ],
    })
  })

  it("passes a domain error through untouched and does not retry it", async () => {
    const calls = { count: 0 }
    const handlers = handler(Divide, async ({ by }) => {
      calls.count += 1
      return by === 0 ? err("DivideByZero" as const) : ok(1 / by)
    })
    const workflow = defineWorkflow({ name: "divide" }, function* (by: number) {
      return yield* call(Divide.make({ by }))
    })
    const result = await runEphemeral(workflow, 0, { handlers })
    expect(result).toMatchObject({ ok: true, output: err("DivideByZero") })
    expect(calls.count).toBe(1)
  })

  it("retries a rejecting handler maxAttempts times, then hands the workflow Unavailable", async () => {
    const calls = { count: 0 }
    const handlers = handler(Double, async () => {
      calls.count += 1
      throw new Error("connection reset")
    })
    const workflow = defineWorkflow({ name: "branching" }, function* () {
      const outcome = yield* call(Double.make({ n: 1 }))
      if (outcome.ok) return "doubled"
      return outcome.error.tag === "Unavailable" ? `unavailable: ${outcome.error.detail}` : "domain error"
    })
    const result = await runEphemeral(workflow, undefined, {
      handlers,
      policies: { [Double.type]: { ...fast, maxAttempts: 4 } },
    })
    expect(result).toMatchObject({ ok: true, output: "unavailable: connection reset" })
    expect(calls.count).toBe(4)
  })

  it("recovers when a retry succeeds", async () => {
    const calls = { count: 0 }
    const handlers = handler(Double, async ({ n }) => {
      calls.count += 1
      if (calls.count < 3) throw new Error("flaky")
      return ok(n * 2)
    })
    const result = await runEphemeral(callOnce(Double.make({ n: 5 })), undefined, {
      handlers,
      policies: { [Double.type]: fast },
    })
    expect(result).toMatchObject({ ok: true, output: ok(10) })
    expect(calls.count).toBe(3)
  })

  it("times a hanging attempt out, aborts its signal and reports Unavailable", async () => {
    const signals: AbortSignal[] = []
    const handlers = handler(Double, (_payload, context) => {
      signals.push(context.signal)
      return new Promise(() => undefined)
    })
    const result = await runEphemeral(callOnce(Double.make({ n: 1 })), undefined, {
      handlers,
      policies: { [Double.type]: { ...fast, maxAttempts: 2, timeoutMillis: 20 } },
    })
    expect(result).toMatchObject({
      ok: true,
      output: err({ tag: "Unavailable", requestType: Double.type, detail: "timed out after 20 ms" }),
    })
    expect(signals).toHaveLength(2)
    expect(signals.every((signal) => signal.aborted)).toBe(true)
  })

  it("applies a per-request-type policy only to that type", async () => {
    const calls = { double: 0, other: 0 }
    const Other = defineRequest<void, never, string>()("test/Other")
    const handlers = combineHandlers(
      handler(Double, async () => {
        calls.double += 1
        throw new Error("down")
      }),
      handler(Other, async () => {
        calls.other += 1
        throw new Error("down")
      }),
    )
    const workflow = defineWorkflow({ name: "two" }, function* () {
      yield* call(Double.make({ n: 1 }))
      yield* call(Other.make())
      return "done"
    })
    await runEphemeral(workflow, undefined, {
      handlers,
      policies: { [Double.type]: { ...fast, maxAttempts: 2 }, [Other.type]: { ...fast, maxAttempts: 1 } },
    })
    expect(calls).toEqual({ double: 2, other: 1 })
    expect(defaultPolicy).toEqual({ maxAttempts: 3, baseDelayMillis: 50, timeoutMillis: 5000 })
  })

  it("answers a request with no handler as Unavailable, without retrying", async () => {
    const workflow = defineWorkflow({ name: "orphan" }, function* () {
      return yield* call(Orphan.make())
    })
    const result = await runEphemeral(workflow, undefined, { handlers: {} })
    expect(result).toMatchObject({
      ok: true,
      output: err({ tag: "Unavailable", requestType: Orphan.type, detail: "no handler for test/Orphan" }),
    })
  })

  it("gives each step the key workflowId/path, stable across retries", async () => {
    const seen: HandlerContext[] = []
    const handlers = handler(Double, async ({ n }, context) => {
      seen.push(context)
      if (seen.length === 1) throw new Error("once")
      return ok(n)
    })
    const workflow = defineWorkflow({ name: "keys" }, function* () {
      yield* call(Double.make({ n: 1 }))
      yield* call(Double.make({ n: 2 }))
    })
    await runEphemeral(workflow, undefined, {
      handlers,
      workflowId: "order-42",
      policies: { [Double.type]: fast },
    })
    expect(seen.map((context) => context.idempotencyKey)).toEqual([
      "order-42/0",
      "order-42/0",
      "order-42/1",
    ])
    expect(seen.map((context) => [context.workflowId, context.path])).toEqual([
      ["order-42", "0"],
      ["order-42", "0"],
      ["order-42", "1"],
    ])
  })

  describe("built-ins", () => {
    const stamp = defineWorkflow({ name: "stamp" }, function* () {
      const now = yield* call(Now.make())
      const id = yield* call(NewId.make())
      return { now, id }
    })

    it("answer from the real clock and a UUID-shaped id by default", async () => {
      const before = Date.now()
      const result = await runEphemeral(stamp, undefined, { handlers: {} })
      expect(result.ok && result.output.now.ok && result.output.now.value.epochMillis).toBeGreaterThanOrEqual(before)
      expect(result.ok && result.output.id.ok && result.output.id.value).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      )
    })

    const idOf = async (workflowId: string) => {
      const result = await runEphemeral(stamp, undefined, { handlers: {}, workflowId })
      return result.ok && result.output.id.ok ? result.output.id.value : undefined
    }

    it("derive NewId from the step key: the same workflow id gives the same id, another gives another", async () => {
      const [first, again, other] = [await idOf("key-1"), await idOf("key-1"), await idOf("key-2")]
      expect(first).toBeDefined()
      expect(again).toBe(first)
      expect(other).not.toBe(first)
    })

    it("give each step of one run its own id", async () => {
      const twoIds = defineWorkflow({ name: "twoIds" }, function* () {
        const first = yield* call(NewId.make())
        const second = yield* call(NewId.make())
        return [first, second] as const
      })
      const result = await runEphemeral(twoIds, undefined, { handlers: {}, workflowId: "key-1" })
      expect(result.ok && result.output[0]).not.toEqual(result.ok && result.output[1])
    })

    it("yield to handlers the caller supplies", async () => {
      const handlers = combineHandlers(
        handler(Now, async () => ok({ epochMillis: 1_000 })),
        handler(NewId, async () => ok("fixed-id")),
      )
      const result = await runEphemeral(stamp, undefined, { handlers })
      expect(result).toMatchObject({ ok: true, output: { now: ok({ epochMillis: 1_000 }), id: ok("fixed-id") } })
    })
  })

  it("returns WorkflowCrashed with the history so far when the body throws", async () => {
    const workflow = defineWorkflow({ name: "crashy" }, function* () {
      yield* call(Double.make({ n: 1 }))
      throw new Error("boom")
    })
    const result = await runEphemeral(workflow, undefined, { handlers: doubleHandler })
    expect(result).toEqual({
      ok: false,
      error: { tag: "WorkflowCrashed", message: "boom" },
      history: [{ path: "0", request: Double.make({ n: 1 }), result: ok(2) }],
    })
  })

  it("reports a crash before the first request with an empty history", async () => {
    const workflow = defineWorkflow({ name: "crashAtOnce" }, function* () {
      yield* [] as never[]
      throw new Error("early")
    })
    const result = await runEphemeral(workflow, undefined, { handlers: {} })
    expect(result).toEqual({ ok: false, error: { tag: "WorkflowCrashed", message: "early" }, history: [] })
  })

  it("traces the run and each request as spans", async () => {
    const spans: Tracer.NativeSpan[] = []
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options)
        spans.push(span)
        return span
      },
    })
    const handlers = combineHandlers(
      doubleHandler,
      handler(Divide, async () => err("DivideByZero" as const)),
    )
    const workflow = defineWorkflow({ name: "traced", version: 7 }, function* () {
      yield* call(Double.make({ n: 1 }))
      yield* call(Divide.make({ by: 0 }))
      yield* call(Orphan.make())
    })
    await runEphemeralTraced(workflow, undefined, { handlers, workflowId: "wf-1" }, tracer)

    expect(spans.map((span) => span.name)).toEqual([
      "workflow traced",
      "request test/Double",
      "request test/Divide",
      "request test/Orphan",
    ])
    const [run, ...requests] = spans
    expect(Object.fromEntries(run?.attributes ?? [])).toEqual({
      "workflow.id": "wf-1",
      "workflow.name": "traced",
      "workflow.version": 7,
    })
    expect(requests.map((span) => Object.fromEntries(span.attributes))).toEqual([
      {
        "workflow.id": "wf-1",
        "workflow.step": "0",
        "request.type": "test/Double",
        "request.idempotency_key": "wf-1/0",
        "request.attempts": 1,
        "request.outcome": "ok",
      },
      {
        "workflow.id": "wf-1",
        "workflow.step": "1",
        "request.type": "test/Divide",
        "request.idempotency_key": "wf-1/1",
        "request.attempts": 1,
        "request.outcome": "error",
      },
      {
        "workflow.id": "wf-1",
        "workflow.step": "2",
        "request.type": "test/Orphan",
        "request.idempotency_key": "wf-1/2",
        "request.attempts": 0,
        "request.outcome": "unavailable",
      },
    ])
    expect(requests.every((span) => span.parent._tag === "Some" && span.parent.value === run)).toBe(true)
  })

  it("records the attempt count and unavailable outcome on a retried request's span", async () => {
    const spans: Tracer.NativeSpan[] = []
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options)
        spans.push(span)
        return span
      },
    })
    const handlers = handler(Double, async () => {
      throw new Error("down")
    })
    await runEphemeralTraced(
      callOnce(Double.make({ n: 1 })),
      undefined,
      { handlers, policies: { [Double.type]: { ...fast, maxAttempts: 3 } } },
      tracer,
    )
    const request = spans.find((span) => span.name === "request test/Double")
    expect(request?.attributes.get("request.attempts")).toBe(3)
    expect(request?.attributes.get("request.outcome")).toBe("unavailable")
  })
})
