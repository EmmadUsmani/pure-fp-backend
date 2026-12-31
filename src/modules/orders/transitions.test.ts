import { describe, expect, it } from "vitest"
import { cancel, pay, place, reserve, ship } from "./transitions.pure.ts"
import { evolve } from "./evolve.pure.ts"
import {
  cancelledFromPending,
  cancelledFromReserved,
  charge,
  holds,
  lines,
  o1,
  paid,
  pending,
  reserved,
  shipment,
  shipped,
  total,
} from "./orders.fixtures.ts"

describe("typed transitions", () => {
  it("walk an order through its lifecycle, carrying earlier facts forward", () => {
    expect(pending).toEqual({ id: o1, lines, totalCents: total, status: "pending" })
    expect(reserved).toEqual({ ...pending, status: "reserved", holdIds: holds })
    expect(paid).toEqual({ ...reserved, status: "paid", chargeId: charge })
    expect(shipped).toEqual({ ...paid, status: "shipped", shipmentId: shipment })
  })

  it("record where a cancelled order was cancelled from, keeping its holds for compensation", () => {
    expect(cancelledFromPending).toEqual({
      ...pending,
      status: "cancelled",
      reason: "customer",
      cancelledFrom: "pending",
      holdIds: [],
    })
    expect(cancelledFromReserved).toEqual({
      id: o1,
      lines,
      totalCents: total,
      status: "cancelled",
      reason: "outOfStock",
      cancelledFrom: "reserved",
      holdIds: reserved.holdIds,
    })
  })

  it("reject calls from the wrong state at compile time", () => {
    // @ts-expect-error a pending order has no holds yet, so it cannot be paid
    expect(() => pay(pending, charge)).not.toThrow()
    // @ts-expect-error only a paid order can be shipped
    expect(() => ship(reserved, shipment)).not.toThrow()
    // @ts-expect-error a paid order can no longer be cancelled
    expect(() => cancel(paid, "customer")).not.toThrow()
    // @ts-expect-error only a pending order can be reserved
    expect(() => reserve(reserved, holds)).not.toThrow()
    expect(place(o1, lines, total).status).toBe("pending")
  })
})

describe("evolve", () => {
  it("applies events to the state they belong to", () => {
    const events = [
      { type: "OrderPlaced", orderId: o1, lines, totalCents: total },
      { type: "OrderReserved", holdIds: holds },
      { type: "OrderPaid", chargeId: charge },
      { type: "OrderShipped", shipmentId: shipment },
    ] as const
    expect(events.reduce(evolve, undefined)).toEqual(shipped)
  })

  it("leaves the state unchanged for an event that does not apply", () => {
    expect(evolve(undefined, { type: "OrderPaid", chargeId: charge })).toBeUndefined()
    expect(evolve(pending, { type: "OrderPaid", chargeId: charge })).toBe(pending)
    expect(evolve(paid, { type: "OrderReserved", holdIds: holds })).toBe(paid)
    expect(evolve(shipped, { type: "OrderCancelled", reason: "customer" })).toBe(shipped)
    expect(evolve(cancelledFromPending, { type: "OrderCancelled", reason: "outOfStock" })).toBe(cancelledFromPending)
    expect(evolve(reserved, { type: "OrderPlaced", orderId: o1, lines, totalCents: total })).toBe(reserved)
  })
})
