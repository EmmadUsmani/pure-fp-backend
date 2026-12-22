import { describe, expect, it } from "vitest"
import { faulty, faultyEventBus, type FaultOptions } from "../../adapters/faulty/index.ts"
import { SaveOrder } from "../../core/orders/index.ts"
import { err, ok } from "../../core/result.ts"
import { defineRequest } from "../../core/workflow/index.ts"
import { handler, type HandlerContext } from "../../app/runtime/handler.ts"
import { seededRandom } from "../../app/testkit/simulation/index.ts"

const Charge = defineRequest<{ readonly cents: number }, never, number>()("test/Charge")
const context = { workflowId: "w", path: "0", idempotencyKey: "w/0", signal: new AbortController().signal } as HandlerContext

/** A random source that answers the given rolls in turn. */
const rolls = (...values: readonly number[]) => {
  const remaining = [...values]
  return () => remaining.shift() ?? 0.999
}

const charger = () => {
  const charged: number[] = []
  const handlers = handler(Charge, async ({ cents }) => {
    charged.push(cents)
    return ok(charged.length)
  })
  return { charged, handlers }
}

const options = (random: () => number, byName: NonNullable<FaultOptions["rates"]["byName"]>): FaultOptions => ({ random, rates: { default: {}, byName } })

describe("faulty handlers", () => {
  it("passes a call through when the roll lands above every rate", async () => {
    const { charged, handlers } = charger()
    const wrapped = faulty(handlers, options(rolls(0.9), { "test/Charge": { rejectBefore: 0.1, rejectAfter: 0.1 } }))
    expect(await wrapped["test/Charge"]?.({ cents: 5 } as never, context)).toEqual(ok(1))
    expect(charged).toEqual([5])
  })

  it("rejects before the effect: the inner handler never runs", async () => {
    const { charged, handlers } = charger()
    const wrapped = faulty(handlers, options(rolls(0.05), { "test/Charge": { rejectBefore: 0.1, rejectAfter: 0.1 } }))
    await expect(wrapped["test/Charge"]?.({ cents: 5 } as never, context)).rejects.toThrow("rejectBefore")
    expect(charged).toEqual([])
  })

  it("rejects after the effect: the inner handler ran and the caller still sees a rejection", async () => {
    const { charged, handlers } = charger()
    const wrapped = faulty(handlers, options(rolls(0.15), { "test/Charge": { rejectBefore: 0.1, rejectAfter: 0.1 } }))
    await expect(wrapped["test/Charge"]?.({ cents: 5 } as never, context)).rejects.toThrow("rejectAfter")
    expect(charged).toEqual([5])
  })

  it("answers a conflict for a versioned save without running it, and ignores `conflict` for requests with no version", async () => {
    const saved: unknown[] = []
    const handlers = handler(SaveOrder, async (payload) => {
      saved.push(payload)
      return ok({ version: 1 })
    })
    const wrapped = faulty(handlers, options(rolls(0.01), { "orders/Save": { conflict: 0.5 } }))
    expect(await wrapped["orders/Save"]?.({ expectedVersion: 3 } as never, context)).toEqual(err({ tag: "VersionConflict", expected: 3, actual: 4 }))
    expect(saved).toEqual([])

    const { charged, handlers: chargeHandlers } = charger()
    const unversioned = faulty(chargeHandlers, options(rolls(0.01), { "test/Charge": { conflict: 0.5 } }))
    expect(await unversioned["test/Charge"]?.({ cents: 7 } as never, context)).toEqual(ok(1))
    expect(charged).toEqual([7])
  })

  it("injects nothing while disabled", async () => {
    const { handlers } = charger()
    const wrapped = faulty(handlers, { ...options(rolls(0), { "test/Charge": { rejectBefore: 1 } }), enabled: () => false })
    expect(await wrapped["test/Charge"]?.({ cents: 1 } as never, context)).toEqual(ok(1))
  })

  it("injects the same faults for the same seed", async () => {
    const outcomes = async (seed: number) => {
      const random = seededRandom(seed)
      const { handlers } = charger()
      const wrapped = faulty(handlers, options(random.next, { "test/Charge": { rejectBefore: 0.3, rejectAfter: 0.3 } }))
      return Promise.all(
        Array.from({ length: 30 }, async () => (await wrapped["test/Charge"]?.({ cents: 1 } as never, context).then(() => "ok", (thrown: Error) => thrown.message))),
      )
    }
    expect(await outcomes(11)).toEqual(await outcomes(11))
    expect(await outcomes(11)).not.toEqual(await outcomes(12))
  })
})

describe("faulty event bus", () => {
  it("can accept an event and still reject the publish, so the relay publishes it again", async () => {
    const accepted: string[] = []
    const bus = faultyEventBus({ publish: async ({ id }) => void accepted.push(id) }, options(rolls(0.15), { publish: { rejectBefore: 0.1, rejectAfter: 0.1 } }))
    await expect(bus.publish({ id: "e1", aggregatetype: "order", aggregateid: "", type: "OrderPlaced", payload: {} })).rejects.toThrow("rejectAfter")
    expect(accepted).toEqual(["e1"])
  })
})

describe("seeded random", () => {
  it("repeats its sequence for a seed and differs between seeds", () => {
    const draw = (seed: number) => {
      const random = seededRandom(seed)
      return Array.from({ length: 8 }, () => random.int(0, 1_000_000))
    }
    expect(draw(5)).toEqual(draw(5))
    expect(draw(5)).not.toEqual(draw(6))
  })

  it("stays inside its bounds", () => {
    const random = seededRandom(3)
    const samples = Array.from({ length: 2_000 }, () => random.int(2, 4))
    expect(new Set(samples)).toEqual(new Set([2, 3, 4]))
  })
})
