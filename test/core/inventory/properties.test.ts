import * as fc from "fast-check"
import { ok } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { decide } from "../../../core/inventory/decide.ts"
import { evolve } from "../../../core/inventory/evolve.ts"
import { available } from "../../../core/inventory/stock.ts"
import { commandSequence, run, type Step } from "./arbitraries.ts"

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)

// fast-check 5's `assert` returns a Promise; an un-awaited call would pass vacuously.
const forEverySequence = async (check: (steps: readonly Step[]) => void): Promise<void> => {
  await fc.assert(fc.property(commandSequence, (commands) => check(run(commands))))
}

describe("inventory properties over random command sequences", () => {
  it("never oversells: available and onHand stay non-negative", async () => {
    await forEverySequence((steps) =>
      steps.forEach(({ after }) => {
        expect(available(after)).toBeGreaterThanOrEqual(0)
        expect(after.onHand).toBeGreaterThanOrEqual(0)
      }),
    )
  })

  it("conserves units: onHand is restocked minus committed, tallied from the events", async () => {
    await forEverySequence((steps) => {
      const events = steps.flatMap(({ events }) => events)
      const restocked = sum(events.flatMap((event) => (event.type === "Restocked" ? [event.quantity] : [])))
      const committed = sum(events.flatMap((event) => (event.type === "Committed" ? [event.quantity] : [])))
      expect(steps.at(-1)?.after.onHand ?? 0).toBe(restocked - committed)
    })
  })

  it("moves onHand only through Restocked (+q) and Committed (-hold quantity)", async () => {
    await forEverySequence((steps) =>
      steps.forEach(({ before, events, after }) => {
        const delta = sum(
          events.map((event) => {
            switch (event.type) {
              case "Restocked":
                return event.quantity
              case "Committed":
                return -(before.holds.find((hold) => hold.holdId === event.holdId)?.quantity ?? NaN)
              case "Reserved":
              case "Released":
                return 0
            }
          }),
        )
        expect(after.onHand - before.onHand).toBe(delta)
      }),
    )
  })

  it("never emits an event that fails to change the state", async () => {
    await forEverySequence((steps) =>
      steps.forEach(({ before, events }) =>
        events.reduce((state, event) => {
          const next = evolve(state, event)
          expect(next).not.toEqual(state)
          return next
        }, before),
      ),
    )
  })

  it("answers a re-issued accepted Reserve, Release or Commit with no events", async () => {
    await forEverySequence((steps) =>
      steps.forEach(({ command, result, after }) => {
        if (result.ok && command.type !== "Restock") {
          expect(decide(after, command)).toEqual(ok([]))
        }
      }),
    )
  })

  it("never settles a hold both ways, twice, or while it is still active", async () => {
    await forEverySequence((steps) =>
      steps.forEach(({ after }) => {
        const settledIds = after.settled.map(({ holdId }) => holdId)
        const activeIds = after.holds.map(({ holdId }) => holdId)
        const releasedIds = after.settled.filter(({ outcome }) => outcome === "released").map(({ holdId }) => holdId)
        const committedIds = after.settled.filter(({ outcome }) => outcome === "committed").map(({ holdId }) => holdId)
        expect(new Set(settledIds).size).toBe(settledIds.length)
        expect(new Set(activeIds).size).toBe(activeIds.length)
        expect(releasedIds.filter((id) => committedIds.includes(id))).toEqual([])
        expect(activeIds.filter((id) => settledIds.includes(id))).toEqual([])
      }),
    )
  })

  it("keeps the sum of active holds within onHand", async () => {
    await forEverySequence((steps) =>
      steps.forEach(({ after }) => {
        expect(sum(after.holds.map(({ quantity }) => quantity))).toBeLessThanOrEqual(after.onHand)
      }),
    )
  })
})
