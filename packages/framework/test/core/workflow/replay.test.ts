import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { err, ok } from "../../../src/core/result.ts"
import {
  call,
  defineRequest,
  defineWorkflow,
  drive,
  replay,
  type History,
  type Request,
  type Unavailable,
} from "../../../src/core/workflow/index.ts"

const Reserve = defineRequest<{ readonly sku: string }, never, string>()("Reserve")
const Charge = defineRequest<{ readonly cents: number }, never, string>()("Charge")
const Notify = defineRequest<{ readonly to: string }>()("Notify")

const checkout = defineWorkflow({ name: "checkout" }, function* (input: { readonly sku: string }) {
  const hold = yield* call(Reserve.make({ sku: input.sku }))
  if (!hold.ok) return "cancelled" as const
  const charge = yield* call(Charge.make({ cents: 500 }))
  if (!charge.ok) return "unpaid" as const
  yield* call(Notify.make({ to: input.sku }))
  return "paid" as const
})

const answerOk = (request: Request): unknown =>
  request.type === Notify.type ? ok(undefined) : ok(`${request.type}-id`)

const completed = drive(checkout, { sku: "a" }, answerOk)

describe("replay", () => {
  it("returns the first request for an empty history", () => {
    expect(replay(checkout, { sku: "a" }, [])).toEqual({ tag: "next", path: "0", request: Reserve.make({ sku: "a" }) })
  })

  it("returns the next unanswered request after a partial history", () => {
    expect(replay(checkout, { sku: "a" }, completed.history.slice(0, 2))).toEqual({
      tag: "next",
      path: "2",
      request: Notify.make({ to: "a" }),
    })
  })

  it("returns done with the output drive produced for the full history", () => {
    expect(replay(checkout, { sku: "a" }, completed.history)).toEqual({ tag: "done", output: "paid" })
  })

  it("replays recorded failures into the workflow's branches", () => {
    const failed = drive(checkout, { sku: "a" }, () => err({ tag: "Unavailable", requestType: "x", detail: "y" }))
    expect(replay(checkout, { sku: "a" }, failed.history)).toEqual({ tag: "done", output: "cancelled" })
  })

  it("reports non-determinism with the path when the workflow changed", () => {
    const changed = defineWorkflow({ name: "checkout" }, function* (input: { readonly sku: string }) {
      yield* call(Reserve.make({ sku: input.sku }))
      yield* call(Charge.make({ cents: 600 }))
      return "paid" as const
    })
    expect(replay(changed, { sku: "a" }, completed.history)).toEqual({
      tag: "nonDeterminism",
      path: "1",
      recorded: Charge.make({ cents: 500 }),
      yielded: Charge.make({ cents: 600 }),
    })
  })

  it("reports non-determinism when the input differs from the recorded run", () => {
    expect(replay(checkout, { sku: "b" }, completed.history)).toMatchObject({ tag: "nonDeterminism", path: "0" })
  })

  it("reports a history that is longer than the run", () => {
    const shorter = defineWorkflow({ name: "checkout" }, function* (input: { readonly sku: string }) {
      yield* call(Reserve.make({ sku: input.sku }))
      return "short" as const
    })
    expect(replay(shorter, { sku: "a" }, completed.history)).toEqual({ tag: "historyTooLong", path: "1" })
  })

  it("accepts a stored history that went through JSON", () => {
    const stored = JSON.parse(JSON.stringify(completed.history)) as History
    expect(replay(checkout, { sku: "a" }, stored)).toEqual({ tag: "done", output: "paid" })
  })

  it("never mutates the history and starts a fresh run each call", () => {
    const snapshot = structuredClone(completed.history)
    const first = replay(checkout, { sku: "a" }, completed.history)
    const second = replay(checkout, { sku: "a" }, completed.history)
    expect(first).toEqual(second)
    expect(completed.history).toEqual(snapshot)
  })
})

describe("replay of a branching workflow", () => {
  const Roll = defineRequest<{ readonly round: number }, never, number>()("Roll")
  const unavailable: Unavailable = { tag: "Unavailable", requestType: "Roll", detail: "down" }

  const game = defineWorkflow({ name: "game" }, function* (input: { readonly start: number }) {
    const first = yield* call(Roll.make({ round: input.start }))
    if (!first.ok) return -1
    if (first.value % 2 === 0) {
      const second = yield* call(Roll.make({ round: first.value }))
      return second.ok ? second.value : -2
    }
    const second = yield* call(Roll.make({ round: first.value + 1 }))
    const third = yield* call(Roll.make({ round: second.ok ? second.value : 0 }))
    return third.ok ? first.value + third.value : -3
  })

  const response = fc.oneof(fc.integer({ min: -5, max: 5 }).map((value) => ok(value)), fc.constant(err(unavailable)))

  it("replays every prefix to the request drive recorded, and the full history to the same output", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: -3, max: 3 }), fc.array(response, { minLength: 3, maxLength: 3 }), (start, responses) => {
        const cursor = { next: 0 }
        const driven = drive(game, { start }, () => {
          const answer = responses[cursor.next]
          cursor.next += 1
          return answer
        })
        const snapshot = structuredClone(driven.history)
        driven.history.forEach((entry, index) => {
          expect(replay(game, { start }, driven.history.slice(0, index))).toEqual({
            tag: "next",
            path: String(index),
            request: entry.request,
          })
        })
        expect(replay(game, { start }, driven.history)).toEqual({ tag: "done", output: driven.output })
        expect(driven.history).toEqual(snapshot)
      }),
    )
  })
})
