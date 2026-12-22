import * as fc from "fast-check"
import { describe, expect, expectTypeOf, it } from "vitest"
import { err, ok } from "../../../src/core/result.ts"
import {
  Patched,
  call,
  defineRequest,
  defineWorkflow,
  drive,
  patched,
  replay,
  type History,
  type Request,
  type Unavailable,
} from "../../../src/core/workflow/index.ts"

const Reserve = defineRequest<{ readonly sku: string }, never, string>()("Reserve")
const Charge = defineRequest<{ readonly cents: number }, never, string>()("Charge")
const Screen = defineRequest<{ readonly sku: string }, never, string>()("Screen")
const Notify = defineRequest<{ readonly to: string }>()("Notify")

type Input = { readonly sku: string }

/** Before the patch. */
const before = defineWorkflow({ name: "order" }, function* (input: Input) {
  yield* call(Reserve.make({ sku: input.sku }))
  yield* call(Charge.make({ cents: 500 }))
  yield* call(Notify.make({ to: input.sku }))
  return "paid"
})

/** After: a fraud screen is added and the price changed, for new executions only. */
const after = defineWorkflow({ name: "order" }, function* (input: Input) {
  yield* call(Reserve.make({ sku: input.sku }))
  if (yield* patched("fraud-check")) {
    yield* call(Screen.make({ sku: input.sku }))
    yield* call(Charge.make({ cents: 600 }))
  } else {
    yield* call(Charge.make({ cents: 500 }))
  }
  yield* call(Notify.make({ to: input.sku }))
  return "paid"
})

const answer = (request: Request): unknown =>
  request.type === Patched.type ? true : request.type === Notify.type ? ok(undefined) : ok(`${request.type}-id`)

const types = (history: History): readonly string[] => history.map((entry) => entry.request.type)
const input: Input = { sku: "a" }

describe("patched", () => {
  it("yields a Patched request and returns its boolean answer", () => {
    const generator = patched("x")
    expect(generator.next().value).toEqual(Patched.make({ id: "x" }))
    expect(generator.next(true)).toEqual({ done: true, value: true })
    const declined = patched("x")
    declined.next()
    expect(declined.next(false)).toEqual({ done: true, value: false })
    const unanswered = patched("x")
    unanswered.next()
    expect(unanswered.next(undefined)).toEqual({ done: true, value: false })
    expectTypeOf(patched("x")).toEqualTypeOf<Generator<Request, boolean, unknown>>()
  })

  it("(a) records Patched in a fresh run and takes the new branch", () => {
    const driven = drive(after, input, answer)
    expect(types(driven.history)).toEqual(["Reserve", Patched.type, "Screen", "Charge", "Notify"])
    expect(driven.history[1]).toEqual({ path: "1", request: Patched.make({ id: "fraud-check" }), result: true })
    expect(driven.history[3]?.request).toEqual(Charge.make({ cents: 600 }))
    expect(replay(after, input, [])).toEqual({ tag: "next", path: "0", request: Reserve.make({ sku: "a" }) })
    expect(replay(after, input, driven.history.slice(0, 1))).toEqual({
      tag: "next",
      path: "1",
      request: Patched.make({ id: "fraud-check" }),
    })
  })

  it("(b) replays a history recorded by the old workflow through the new one, on the old branch", () => {
    const recorded = drive(before, input, answer)
    expect(replay(after, input, recorded.history)).toEqual({ tag: "done", output: "paid" })
    expect(replay(after, input, recorded.history.slice(0, 2))).toEqual({
      tag: "next",
      path: "2",
      request: Notify.make({ to: "a" }),
    })
    const stored = JSON.parse(JSON.stringify(recorded.history)) as History
    expect(replay(after, input, stored)).toEqual({ tag: "done", output: "paid" })
  })

  it("(c) replays a history recorded by the new workflow, on the new branch", () => {
    const recorded = drive(after, input, answer)
    expect(replay(after, input, recorded.history)).toEqual({ tag: "done", output: "paid" })
    expect(replay(after, input, recorded.history.slice(0, 3))).toEqual({
      tag: "next",
      path: "3",
      request: Charge.make({ cents: 600 }),
    })
  })

  it("the old workflow cannot replay a history that holds the marker", () => {
    const recorded = drive(after, input, answer)
    expect(replay(before, input, recorded.history)).toMatchObject({ tag: "nonDeterminism", path: "1" })
  })

  it("at the patch point of an unfinished old run, treats it as a new execution", () => {
    expect(replay(after, input, drive(before, input, answer).history.slice(0, 1))).toEqual({
      tag: "next",
      path: "1",
      request: Patched.make({ id: "fraud-check" }),
    })
  })

  it("answers false, consuming nothing, for any other entry, including a different patch id", () => {
    const two = defineWorkflow({ name: "two" }, function* () {
      const second = yield* patched("second")
      const first = yield* patched("first")
      yield* call(Notify.make({ to: "z" }))
      return { first, second }
    })
    const recordedWithFirst: History = [
      { path: "0", request: Patched.make({ id: "first" }), result: true },
      { path: "1", request: Notify.make({ to: "z" }), result: ok(undefined) },
    ]
    expect(replay(two, input, recordedWithFirst)).toEqual({ tag: "done", output: { first: true, second: false } })
    expect(replay(two, input, recordedWithFirst.slice(0, 1))).toEqual({
      tag: "next",
      path: "1",
      request: Notify.make({ to: "z" }),
    })
    expect(replay(two, input, [])).toEqual({ tag: "next", path: "0", request: Patched.make({ id: "second" }) })
  })

  it("feeds the recorded result of a matching marker, whatever it was", () => {
    const flagged = defineWorkflow({ name: "f" }, function* () {
      return yield* patched("x")
    })
    expect(replay(flagged, input, [{ path: "0", request: Patched.make({ id: "x" }), result: false }])).toEqual({
      tag: "done",
      output: false,
    })
  })

  it("reports a history that is longer than the run after a patch that consumed nothing", () => {
    const lonely = defineWorkflow({ name: "l" }, function* () {
      return yield* patched("x")
    })
    expect(replay(lonely, input, [{ path: "0", request: Notify.make({ to: "q" }), result: ok(undefined) }])).toEqual({
      tag: "historyTooLong",
      path: "0",
    })
  })

  describe("(d) property: patching leaves in-flight old histories untouched", () => {
    const Step = defineRequest<{ readonly index: number; readonly after: number }, never, number>()("Step")
    const Extra = defineRequest<{ readonly index: number }>()("Extra")

    /** The old workflow: `length` steps, each depending on the previous answer. */
    const oldBody = (length: number) =>
      defineWorkflow({ name: "chain" }, function* () {
        const results: number[] = []
        for (const index of Array.from({ length }, (_item, position) => position)) {
          const outcome = yield* call(Step.make({ index, after: results.at(-1) ?? 0 }))
          results.push(outcome.ok ? outcome.value : -1)
        }
        return results
      })

    /** The same workflow with a patch before step `at`; new executions also run `Extra` there. */
    const patchedBody = (length: number, at: number) =>
      defineWorkflow({ name: "chain" }, function* () {
        const results: number[] = []
        for (const index of Array.from({ length }, (_item, position) => position)) {
          if (index === at && (yield* patched("extra"))) yield* call(Extra.make({ index }))
          const outcome = yield* call(Step.make({ index, after: results.at(-1) ?? 0 }))
          results.push(outcome.ok ? outcome.value : -1)
        }
        return results
      })

    const unavailable: Unavailable = { tag: "Unavailable", requestType: "Step", detail: "down" }
    const response = fc.oneof(fc.integer({ min: 0, max: 9 }).map((value) => ok(value)), fc.constant(err(unavailable)))

    it("replays every prefix without non-determinism and yields the old workflow's next requests", async () => {
      await fc.assert(
        fc.property(
          fc.integer({ min: 1, max: 6 }),
          fc.nat({ max: 5 }),
          fc.array(response, { minLength: 6, maxLength: 6 }),
          (length, rawAt, responses) => {
            const at = rawAt % length
            const old = oldBody(length)
            const next = patchedBody(length, at)
            const cursor = { next: 0 }
            const recorded = drive(old, input, () => {
              const result = responses[cursor.next]
              cursor.next += 1
              return result
            })
            Array.from({ length: recorded.history.length + 1 }, (_item, prefix) => prefix).forEach((prefix) => {
              const history = recorded.history.slice(0, prefix)
              const replayed = replay(next, input, history)
              expect(replayed.tag).not.toBe("nonDeterminism")
              expect(replayed.tag).not.toBe("historyTooLong")
              // A prefix ending exactly at the patch point is indistinguishable from a new execution.
              expect(replayed).toEqual(
                prefix === at
                  ? { tag: "next", path: String(at), request: Patched.make({ id: "extra" }) }
                  : replay(old, input, history),
              )
            })
          },
        ),
      )
    })

    it("takes the new branch once the marker is recorded, and keeps it on replay", async () => {
      await fc.assert(
        fc.property(fc.integer({ min: 1, max: 6 }), fc.nat({ max: 5 }), (length, rawAt) => {
          const at = rawAt % length
          const workflow = patchedBody(length, at)
          const recorded = drive(workflow, input, (request) =>
            request.type === Patched.type ? true : ok(request.type === Step.type ? 1 : undefined),
          )
          expect(types(recorded.history).slice(at, at + 2)).toEqual([Patched.type, "Extra"])
          expect(replay(workflow, input, recorded.history)).toEqual({ tag: "done", output: recorded.output })
        }),
      )
    })
  })
})
