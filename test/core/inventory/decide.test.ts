import { err, ok } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { Quantity } from "../../../core/brand.ts"
import { decide } from "../../../core/inventory/decide.ts"
import { evolve } from "../../../core/inventory/evolve.ts"
import { available, emptyStock } from "../../../core/inventory/stock.ts"
import type { Command, Hold, StockItem } from "../../../core/inventory/types.ts"
import { holdId, orderId, quantity, sku, valid } from "./arbitraries.ts"

const hold: Hold = { holdId: holdId("h1"), orderId: orderId("o1"), quantity: quantity(3) }

const stocked: StockItem = { ...emptyStock(sku), onHand: quantity(10) }
const held: StockItem = { ...stocked, holds: [hold] }
const released: StockItem = { ...stocked, settled: [{ holdId: hold.holdId, outcome: "released" }] }
const committed: StockItem = {
  ...stocked,
  onHand: quantity(7),
  settled: [{ holdId: hold.holdId, outcome: "committed" }],
}

const reserve = (overrides: Partial<Extract<Command, { type: "Reserve" }>> = {}): Command => ({
  type: "Reserve",
  holdId: hold.holdId,
  orderId: hold.orderId,
  quantity: hold.quantity,
  ...overrides,
})

describe("emptyStock and available", () => {
  it("starts with nothing on hand, no holds and nothing settled", () => {
    expect(emptyStock(sku)).toEqual({ sku, onHand: 0, holds: [], settled: [] })
  })

  it("is units on hand minus the active holds", () => {
    expect(available(held)).toBe(7)
    expect(available(stocked)).toBe(10)
  })
})

describe("decide Restock", () => {
  it("adds units", () => {
    expect(decide(emptyStock(sku), { type: "Restock", quantity: quantity(5) })).toEqual(
      ok([{ type: "Restocked", quantity: 5 }]),
    )
  })

  it("rejects zero", () => {
    expect(decide(stocked, { type: "Restock", quantity: quantity(0) })).toEqual(err({ tag: "InvalidQuantity" }))
  })

  it("rejects a restock that would leave the safe integer range", () => {
    const nearlyFull = { ...emptyStock(sku), onHand: quantity(Number.MAX_SAFE_INTEGER) }
    expect(decide(nearlyFull, { type: "Restock", quantity: quantity(1) })).toEqual(err({ tag: "QuantityOverflow" }))
    expect(decide(nearlyFull, { type: "Restock", quantity: quantity(0) })).toEqual(err({ tag: "InvalidQuantity" }))
  })

  it("accepts a restock that lands exactly on the largest safe integer", () => {
    const state = { ...emptyStock(sku), onHand: quantity(Number.MAX_SAFE_INTEGER - 1) }
    expect(decide(state, { type: "Restock", quantity: quantity(1) }).ok).toBe(true)
  })
})

describe("decide Reserve", () => {
  it("takes a hold when enough is available", () => {
    expect(decide(stocked, reserve())).toEqual(ok([{ type: "Reserved", hold }]))
  })

  it("can reserve everything that is available", () => {
    expect(decide(stocked, reserve({ quantity: quantity(10) })).ok).toBe(true)
    expect(decide(held, reserve({ holdId: holdId("h2"), quantity: quantity(7) })).ok).toBe(true)
  })

  it("rejects zero", () => {
    expect(decide(stocked, reserve({ quantity: quantity(0) }))).toEqual(err({ tag: "InvalidQuantity" }))
  })

  it("rejects more than is available, counting active holds", () => {
    expect(decide(held, reserve({ holdId: holdId("h2"), quantity: quantity(8) }))).toEqual(
      err({ tag: "InsufficientStock", available: 7, requested: 8 }),
    )
  })

  it("treats an identical retry of an active hold as a no-op", () => {
    expect(decide(held, reserve())).toEqual(ok([]))
  })

  it("rejects an active holdId reused with a different order or quantity", () => {
    const conflict = err({ tag: "ConflictingCommand", command: "Reserve" })
    expect(decide(held, reserve({ orderId: orderId("o2") }))).toEqual(conflict)
    expect(decide(held, reserve({ quantity: quantity(4) }))).toEqual(conflict)
  })

  it("rejects a holdId that was already released or committed", () => {
    expect(decide(released, reserve())).toEqual(err({ tag: "HoldAlreadyReleased", holdId: hold.holdId }))
    expect(decide(committed, reserve())).toEqual(err({ tag: "HoldAlreadyCommitted", holdId: hold.holdId }))
  })
})

describe("decide Release", () => {
  it("releases an active hold", () => {
    expect(decide(held, { type: "Release", holdId: hold.holdId })).toEqual(
      ok([{ type: "Released", holdId: hold.holdId }]),
    )
  })

  it("is a no-op when already released", () => {
    expect(decide(released, { type: "Release", holdId: hold.holdId })).toEqual(ok([]))
  })

  it("rejects a hold that was committed", () => {
    expect(decide(committed, { type: "Release", holdId: hold.holdId })).toEqual(
      err({ tag: "HoldAlreadyCommitted", holdId: hold.holdId }),
    )
  })

  it("is a no-op for a hold that was never taken", () => {
    expect(decide(stocked, { type: "Release", holdId: holdId("never") })).toEqual(ok([]))
  })
})

describe("decide Commit", () => {
  it("commits an active hold with its quantity", () => {
    expect(decide(held, { type: "Commit", holdId: hold.holdId })).toEqual(
      ok([{ type: "Committed", holdId: hold.holdId, quantity: 3 }]),
    )
  })

  it("is a no-op when already committed", () => {
    expect(decide(committed, { type: "Commit", holdId: hold.holdId })).toEqual(ok([]))
  })

  it("rejects a hold that was released", () => {
    expect(decide(released, { type: "Commit", holdId: hold.holdId })).toEqual(
      err({ tag: "HoldAlreadyReleased", holdId: hold.holdId }),
    )
  })

  it("rejects an unknown hold", () => {
    expect(decide(stocked, { type: "Commit", holdId: holdId("never") })).toEqual(
      err({ tag: "HoldNotFound", holdId: holdId("never") }),
    )
  })
})

describe("evolve", () => {
  it("applies each event", () => {
    expect(evolve(emptyStock(sku), { type: "Restocked", quantity: quantity(10) })).toEqual(stocked)
    expect(evolve(stocked, { type: "Reserved", hold })).toEqual(held)
    expect(evolve(held, { type: "Released", holdId: hold.holdId })).toEqual(released)
    expect(evolve(held, { type: "Committed", holdId: hold.holdId, quantity: hold.quantity })).toEqual(committed)
  })

  it("returns the state unchanged for an event that does not apply", () => {
    const unknown = holdId("never")
    expect(evolve(held, { type: "Reserved", hold })).toBe(held)
    expect(evolve(released, { type: "Reserved", hold })).toBe(released)
    expect(evolve(stocked, { type: "Released", holdId: unknown })).toBe(stocked)
    expect(evolve(stocked, { type: "Committed", holdId: unknown, quantity: quantity(1) })).toBe(stocked)
    expect(evolve(held, { type: "Committed", holdId: hold.holdId, quantity: quantity(1) })).toBe(held)
    const full = { ...stocked, onHand: valid(Quantity(Number.MAX_SAFE_INTEGER)) }
    expect(evolve(full, { type: "Restocked", quantity: quantity(1) })).toBe(full)
  })
})
