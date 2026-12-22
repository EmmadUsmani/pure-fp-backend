import * as fc from "fast-check"
import { describe, expect, expectTypeOf, it } from "vitest"
import { err, ok, type Result } from "../../../src/core/result.ts"
import {
  AwaitAny,
  StartChild,
  awaitChild,
  childSignal,
  defineWorkflow,
  drive,
  startChild,
  type AwaitAnyTimeout,
  type ChildFailed,
  type ChildHandle,
  type Request,
  type Unavailable,
  type Workflow,
} from "../../../src/core/workflow/index.ts"

const doubler = defineWorkflow({ name: "doubler" }, function* (input: number) {
  yield* []
  return input * 2
})

const PARENT_ID = "parent-1"

/** Parent: start a child, then wait for it with an optional deadline. */
const parent = defineWorkflow({ name: "parent" }, function* (input: { readonly n: number; readonly deadline?: number }) {
  const started = yield* startChild(doubler, input.n)
  if (!started.ok) return started
  return yield* awaitChild(started.value, input.deadline === undefined ? undefined : { deadlineEpochMillis: input.deadline })
})

/** What the runtime does: child ids are `${parentId}/${path}`; the completion arrives as a signal payload. */
const runtime =
  (completion: Result<AwaitAnyTimeout, unknown>) =>
  (request: Request, path: string): unknown => {
    if (request.type === StartChild.type) return ok({ childId: `${PARENT_ID}/${path}` })
    if (request.type === AwaitAny.type) {
      const { signals } = request.payload as { readonly signals: readonly string[] }
      return completion.ok ? ok({ signal: signals[0], payload: completion.value }) : completion
    }
    return ok(undefined)
  }

const runParent = (input: { readonly n: number; readonly deadline?: number }, completion: Result<AwaitAnyTimeout, unknown>) => {
  const answer = runtime(completion)
  const cursor = { next: 0 }
  return drive(parent, input, (request) => {
    const path = String(cursor.next)
    cursor.next += 1
    return answer(request, path)
  })
}

describe("startChild", () => {
  it("yields a StartChild with the child's name and input, and returns the handle", () => {
    const { history, output } = runParent({ n: 4 }, ok({ ok: true, output: 8 }))
    expect(history[0]?.request).toEqual(StartChild.make({ workflow: "doubler", input: 4 }))
    expect(history[0]?.result).toEqual(ok({ childId: `${PARENT_ID}/0` }))
    expect(output).toEqual(ok(8))
  })

  it("is unavailable, without waiting, when the child could not be started", () => {
    const unavailable: Unavailable = { tag: "Unavailable", requestType: StartChild.type, detail: "down" }
    const { history, output } = drive(parent, { n: 1 }, () => err(unavailable))
    expect(history).toHaveLength(1)
    expect(output).toEqual(err(unavailable))
  })

  it("types the handle by the child's output and the input by the child's input", () => {
    expectTypeOf(startChild(doubler, 1)).toEqualTypeOf<
      Generator<Request, Result<Unavailable, ChildHandle<number>>, unknown>
    >()
    // @ts-expect-error the child takes a number
    startChild(doubler, "one")
  })
})

describe("awaitChild", () => {
  it("awaits the child's completion signal, with the deadline only when given", () => {
    const withDeadline = runParent({ n: 1, deadline: 99 }, ok({ ok: true, output: 2 }))
    expect(withDeadline.history[1]?.request).toEqual(
      AwaitAny.make({ signals: [childSignal(`${PARENT_ID}/0`)], deadlineEpochMillis: 99 }),
    )
    const without = runParent({ n: 1 }, ok({ ok: true, output: 2 }))
    expect(without.history[1]?.request).toEqual(AwaitAny.make({ signals: ["workflow.completed:parent-1/0"] }))
  })

  it("returns the child's output when it succeeded", async () => {
    await fc.assert(
      fc.property(fc.integer(), (n) => {
        expect(runParent({ n }, ok({ ok: true, output: n * 2 })).output).toEqual(ok(n * 2))
      }),
    )
  })

  it("returns ChildFailed with the child's error when it failed", async () => {
    await fc.assert(
      fc.property(fc.string(), (error) => {
        expect(runParent({ n: 1 }, ok({ ok: false, error })).output).toEqual(err({ tag: "ChildFailed", error }))
      }),
    )
  })

  it("returns Timeout when the deadline passes first", () => {
    expect(runParent({ n: 1, deadline: 5 }, err({ tag: "Timeout" })).output).toEqual(err({ tag: "Timeout" }))
  })

  it("returns Unavailable when the wait got no answer", () => {
    const unavailable: Unavailable = { tag: "Unavailable", requestType: AwaitAny.type, detail: "down" }
    const answered = drive(parent, { n: 1 }, (request) =>
      request.type === StartChild.type ? ok({ childId: "c" }) : err(unavailable),
    )
    expect(answered.output).toEqual(err(unavailable))
  })

  it("treats a payload that is not a completion as a failed child", async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.constant(undefined), fc.constant(null), fc.integer(), fc.string(), fc.constant({ ok: "yes" }), fc.constant({ ok: false })), (payload) => {
        expect(runParent({ n: 1 }, ok(payload)).output).toEqual(
          err({ tag: "ChildFailed", error: "malformed completion signal" }),
        )
      }),
    )
  })

  it("types the result by the handle's output", () => {
    const handle: ChildHandle<number> = { childId: "c" }
    expectTypeOf(awaitChild(handle)).toEqualTypeOf<
      Generator<Request, Result<ChildFailed | AwaitAnyTimeout | Unavailable, number>, unknown>
    >()
    const child: Workflow<string, number> = defineWorkflow({ name: "c" }, function* (input: string) {
      yield* []
      return input.length
    })
    expectTypeOf<ReturnType<typeof startChild<string, number>>>().toEqualTypeOf<
      Generator<Request, Result<Unavailable, ChildHandle<number>>, unknown>
    >()
    expect(child.name).toBe("c")
  })

  it("names the signal after the child id", () => {
    expect(childSignal("p/3")).toBe("workflow.completed:p/3")
  })
})
