import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { err, ok } from "../../../src/core/result.ts"
import {
  call,
  defineRequest,
  defineWorkflow,
  drive,
  feedLive,
  patched,
  replay,
  replayLive,
  type History,
  type HistoryEntry,
} from "../../../src/core/workflow/index.ts"

const Charge = defineRequest<{ readonly cents: number }, never, string>()("Charge")
const Notify = defineRequest<{ readonly to: string }>()("Notify")

const order = defineWorkflow({ name: "order" }, function* (cents: number) {
  const fraud = yield* patched("fraud-check")
  const charge = yield* call(Charge.make({ cents }))
  if (!charge.ok) return "unpaid" as const
  if (fraud) yield* call(Notify.make({ to: "risk" }))
  yield* call(Notify.make({ to: "customer" }))
  return "paid" as const
})

const script = fc.array(fc.boolean(), { minLength: 4, maxLength: 4 })

/** The history the workflow records when `answers[i]` says whether request `i` succeeds. */
const recorded = (cents: number, answers: readonly boolean[]): History => {
  const counter = { index: 0 }
  return drive(order, cents, (request) => {
    const answer = answers[counter.index] ?? true
    counter.index += 1
    return request.type === "framework/Patched" ? true : answer ? ok("done") : err({ tag: "Unavailable", requestType: request.type, detail: "down" })
  }).history
}

type Damage = "none" | "retarget" | "extend" | "dropFirst"

const damaged = (history: History, damage: Damage): History => {
  const [first, ...rest] = history
  if (damage === "retarget" && first !== undefined) {
    return [{ ...first, request: { type: "Charge", payload: { cents: -1 } } }, ...rest]
  }
  if (damage === "extend") return [...history, { path: String(history.length), request: Notify.make({ to: "x" }), result: ok(undefined) }]
  if (damage === "dropFirst") return rest
  return history
}

describe("replayLive", () => {
  it("agrees with replay on every verdict, whatever the history", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000 }),
        script,
        fc.nat({ max: 5 }),
        fc.constantFrom<Damage>("none", "retarget", "extend", "dropFirst"),
        (cents, answers, cut, damage) => {
          const history = damaged(recorded(cents, answers).slice(0, cut), damage)
          expect(replayLive(order, cents, history).replayed).toEqual(replay(order, cents, history))
        },
      ),
    )
  })

  it("feeding the live generator one result equals replaying the longer history", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000 }), script, fc.nat({ max: 4 }), (cents, answers, cut) => {
        const history = recorded(cents, answers).slice(0, cut)
        const live = replayLive(order, cents, history)
        if (live.replayed.tag !== "next") return
        const answer: HistoryEntry = {
          path: live.replayed.path,
          request: live.replayed.request,
          result: live.replayed.request.type === "framework/Patched" ? true : ok("done"),
        }
        const fed = feedLive(live.generator, answer.result, String(history.length + 1))
        expect(fed).toEqual(replay(order, cents, [...history, answer]))
      }),
    )
  })

  it("keeps the generator running where the history ends", () => {
    const live = replayLive(order, 5, [])
    expect(live.replayed).toMatchObject({ tag: "next", path: "0" })
    expect(feedLive(live.generator, true, "1")).toEqual({ tag: "next", path: "1", request: Charge.make({ cents: 5 }) })
  })
})
