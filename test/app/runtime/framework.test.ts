import { describe, expect, it } from "vitest"
import { combineHandlers, handler, runEphemeral, type HandlerContext } from "../../../app/runtime/index.ts"
import { err, ok } from "../../../core/result.ts"
import {
  All,
  all,
  awaitSignal,
  call,
  Compensate,
  defineRequest,
  defineWorkflow,
  sleepUntil,
  type Request,
} from "../../../core/workflow/index.ts"

const Wait = defineRequest<{ readonly millis: number; readonly label: string }, never, string>()("test/Wait")
const Echo = defineRequest<{ readonly label: string }, never, string>()("test/Echo")

const delay = (millis: number) => new Promise<void>((resolve) => setTimeout(resolve, millis))

const recordingHandlers = (seen: HandlerContext[]) =>
  combineHandlers(
    handler(Wait, async ({ millis, label }, context) => {
      seen.push(context)
      await delay(millis)
      return ok(label)
    }),
    handler(Echo, async ({ label }, context) => {
      seen.push(context)
      return ok(label)
    }),
  )

const callOnce = (request: Request) =>
  defineWorkflow({ name: "callOnce" }, function* () {
    return yield* call(request)
  })

describe("framework requests in the ephemeral runner", () => {
  describe("All", () => {
    it("runs its items concurrently, returning each outcome at its own index", async () => {
      const workflow = defineWorkflow({ name: "parallel" }, function* () {
        return yield* all([
          call(Wait.make({ millis: 50, label: "first" })),
          call(Wait.make({ millis: 50, label: "second" })),
        ])
      })
      const startedAt = performance.now()
      const result = await runEphemeral(workflow, undefined, { handlers: recordingHandlers([]), workflowId: "wf" })
      const elapsed = performance.now() - startedAt

      expect(result).toMatchObject({ ok: true, output: [ok("first"), ok("second")] })
      expect(elapsed).toBeGreaterThanOrEqual(45)
      expect(elapsed).toBeLessThan(95)
    })

    it("keys item i of step p as p.i and nests keys for nested All", async () => {
      const seen: HandlerContext[] = []
      const request = All.make({
        requests: [
          Echo.make({ label: "a" }),
          All.make({ requests: [Echo.make({ label: "b" }), Echo.make({ label: "c" })] }),
        ],
      })
      const result = await runEphemeral(callOnce(request), undefined, {
        handlers: recordingHandlers(seen),
        workflowId: "wf",
      })

      expect(result).toMatchObject({ ok: true, output: ok([ok("a"), ok([ok("b"), ok("c")])]) })
      expect(seen.map((context) => context.idempotencyKey).sort()).toEqual(["wf/0.0", "wf/0.1.0", "wf/0.1.1"])
      expect(seen.map((context) => [context.path, context.workflowId]).sort()).toEqual([
        ["0.0", "wf"],
        ["0.1.0", "wf"],
        ["0.1.1", "wf"],
      ])
    })

    it("never fails: an item that is Unavailable shows up as that item's outcome", async () => {
      const request = All.make({ requests: [Echo.make({ label: "a" }), Wait.make({ millis: 0, label: "b" })] })
      const result = await runEphemeral(callOnce(request), undefined, {
        handlers: handler(Echo, async ({ label }) => ok(label)),
      })
      expect(result).toMatchObject({
        ok: true,
        output: ok([ok("a"), err({ tag: "Unavailable", requestType: Wait.type, detail: "no handler for test/Wait" })]),
      })
    })

    it("answers an empty All with an empty list", async () => {
      const result = await runEphemeral(callOnce(All.make({ requests: [] })), undefined, { handlers: {} })
      expect(result).toMatchObject({ ok: true, output: ok([]) })
    })
  })

  it("SleepUntil waits until the epoch time, then succeeds", async () => {
    const workflow = defineWorkflow({ name: "sleeper" }, function* () {
      return yield* sleepUntil(Date.now() + 50)
    })
    const startedAt = performance.now()
    const result = await runEphemeral(workflow, undefined, { handlers: {} })
    const elapsed = performance.now() - startedAt

    expect(result).toMatchObject({ ok: true, output: ok(undefined) })
    expect(elapsed).toBeGreaterThanOrEqual(45)
    expect(elapsed).toBeLessThan(150)
  })

  it("SleepUntil a time already past returns at once", async () => {
    const workflow = defineWorkflow({ name: "pastSleeper" }, function* () {
      return yield* sleepUntil(0)
    })
    const result = await runEphemeral(workflow, undefined, { handlers: {} })
    expect(result).toMatchObject({ ok: true, output: ok(undefined) })
  })

  it("AwaitAny is Unavailable: signals need a durable workflow", async () => {
    const workflow = defineWorkflow({ name: "waiter" }, function* () {
      return yield* awaitSignal("approve")
    })
    const result = await runEphemeral(workflow, undefined, { handlers: {} })
    expect(result).toMatchObject({
      ok: true,
      output: err({ tag: "Unavailable", requestType: "framework/AwaitAny", detail: "signals require a durable workflow" }),
    })
  })

  it("Compensate outside a saga is Unavailable", async () => {
    // Built by type name only: the interpreter must not depend on `Compensate`'s payload.
    const marker: Request = { type: Compensate.type, payload: undefined }
    const result = await runEphemeral(callOnce(marker), undefined, { handlers: {} })
    expect(result).toMatchObject({
      ok: true,
      output: err({
        tag: "Unavailable",
        requestType: "framework/Compensate",
        detail: "compensation registered outside a saga",
      }),
    })
  })
})
