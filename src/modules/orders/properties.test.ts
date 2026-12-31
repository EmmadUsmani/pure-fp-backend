import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { decide } from "./decide.pure.ts"
import { evolve } from "./evolve.pure.ts"
import type { Order } from "./types.pure.ts"
import { commandSequences, run } from "./arbitraries.fixtures.ts"

const statusOf = (state: Order | undefined) => state?.status

const runs = { numRuns: 500 }

describe("order properties over random command sequences", () => {
  it("reaches every status, so the properties below are not vacuous", async () => {
    const sequences = await fc.sample(commandSequences, { numRuns: 1000, seed: 1 })
    const finalStatuses = new Set(
      sequences.map((sequence) => statusOf(run(sequence).at(-1)?.after)),
    )
    expect(finalStatuses).toEqual(new Set([undefined, "pending", "reserved", "paid", "shipped", "cancelled"]))
  })

  it("1. every emitted event changes the state when evolved", async () => {
    await fc.assert(
      fc.property(commandSequences, (sequence) => {
        for (const step of run(sequence)) {
          step.events.reduce<Order | undefined>((state, event) => {
            const next = evolve(state, event)
            expect(next).not.toEqual(state)
            return next
          }, step.before)
        }
      }),
      runs,
    )
  })

  it("2. re-issuing an accepted command yields no events", async () => {
    await fc.assert(
      fc.property(commandSequences, (sequence) => {
        for (const step of run(sequence).filter(({ accepted }) => accepted)) {
          expect(decide(step.after, step.command)).toEqual({ ok: true, value: [] })
        }
      }),
      runs,
    )
  })

  it("3. nothing is emitted once an order is cancelled or shipped", async () => {
    await fc.assert(
      fc.property(commandSequences, (sequence) => {
        const steps = run(sequence)
        steps.forEach((step, index) => {
          const settled = steps.slice(0, index).some(({ after }) => statusOf(after) === "cancelled" || statusOf(after) === "shipped")
          if (settled) expect(step.events).toEqual([])
        })
      }),
      runs,
    )
  })

  it("4. a paid or shipped order always went through reserved", async () => {
    await fc.assert(
      fc.property(commandSequences, (sequence) => {
        const steps = run(sequence)
        steps.forEach((step, index) => {
          if (statusOf(step.after) === "paid" || statusOf(step.after) === "shipped") {
            const history = steps.slice(0, index + 1).map(({ after }) => statusOf(after))
            expect(history).toContain("reserved")
          }
        })
      }),
      runs,
    )
  })

  it("5. totalCents is the sum of quantity times unit price", async () => {
    await fc.assert(
      fc.property(commandSequences, (sequence) => {
        for (const { after } of run(sequence)) {
          if (after !== undefined) {
            expect(after.lines.length).toBeGreaterThan(0)
            expect(after.totalCents).toBe(after.lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0))
          }
        }
      }),
      runs,
    )
  })

  it("6. cancelledFrom is the status the order had when it was cancelled", async () => {
    await fc.assert(
      fc.property(commandSequences, (sequence) => {
        for (const { before, after } of run(sequence)) {
          if (after?.status === "cancelled" && before?.status !== "cancelled") {
            expect(after.cancelledFrom).toBe(before?.status)
          }
        }
      }),
      runs,
    )
  })
})
