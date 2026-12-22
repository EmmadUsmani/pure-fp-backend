import * as fc from "fast-check"
import { ok } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { orderFromRow, orderToRow, type OrderRow } from "../../../../adapters/pg/mappers/index.ts"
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
} from "../../../core/orders/fixtures.ts"
import { orderStates, versions } from "./arbitraries.ts"

const row = (order: Parameters<typeof orderToRow>[0], overrides: Partial<OrderRow> = {}): OrderRow => ({
  ...orderToRow(order, 3),
  ...overrides,
})

const corruption = (stored: OrderRow) => {
  const result = orderFromRow(stored)
  return result.ok ? undefined : result.error
}

describe("orderToRow", () => {
  it("writes the status-specific columns of each status and leaves the others empty", () => {
    expect(orderToRow(pending, 0)).toEqual({
      id: o1,
      status: "pending",
      lines,
      totalCents: total,
      holdIds: [],
      chargeId: null,
      shipmentId: null,
      cancelReason: null,
      cancelledFrom: null,
      version: 0,
    })
    expect(orderToRow(reserved, 1)).toMatchObject({ status: "reserved", holdIds: holds, chargeId: null, version: 1 })
    expect(orderToRow(paid, 2)).toMatchObject({ status: "paid", holdIds: holds, chargeId: charge, shipmentId: null })
    expect(orderToRow(shipped, 3)).toMatchObject({ status: "shipped", chargeId: charge, shipmentId: shipment })
    expect(orderToRow(cancelledFromReserved, 4)).toMatchObject({
      status: "cancelled",
      cancelReason: "outOfStock",
      cancelledFrom: "reserved",
      holdIds: holds,
    })
  })
})

describe("order round trip", () => {
  it("fromRow(toRow(order)) is the order, for every state a command sequence reaches", async () => {
    await fc.assert(
      fc.property(orderStates, versions, (states, version) => {
        for (const order of states) {
          expect(orderFromRow(orderToRow(order, version))).toEqual(ok(order))
          expect(orderToRow(order, version).version).toBe(version)
        }
      }),
      { numRuns: 500 },
    )
  })

  it("reaches every status, so the round trip is not vacuous", async () => {
    const statuses = new Set(
      (await fc.sample(orderStates, { numRuns: 300, seed: 1 })).flatMap((states) => states.map(({ status }) => status)),
    )
    expect(statuses).toEqual(new Set(["pending", "reserved", "paid", "shipped", "cancelled"]))
  })

  it("round-trips the fixtures", () => {
    for (const order of [pending, reserved, paid, shipped, cancelledFromPending, cancelledFromReserved]) {
      expect(orderFromRow(orderToRow(order, 1))).toEqual(ok(order))
    }
  })
})

describe("orderFromRow", () => {
  it("reports an unknown status as a corrupt row naming the table and key", () => {
    expect(corruption(row(pending, { status: "refunded" }))).toEqual({
      tag: "CorruptRow",
      table: "orders",
      key: o1,
      reason: 'status: "refunded" is not one of pending, reserved, paid, shipped, cancelled',
    })
  })

  it.each([
    ["a paid order without a charge", row(paid, { chargeId: null }), "chargeId"],
    ["a pending order that has a charge", row(pending, { chargeId: charge }), "chargeId must be empty"],
    ["a pending order that has holds", row(pending, { holdIds: [...holds] }), "holdIds must be empty"],
    ["a reserved order without holds", row(reserved, { holdIds: [] }), "holdIds must not be empty"],
    ["a reserved order that has a shipment", row(reserved, { shipmentId: shipment }), "shipmentId must be empty"],
    ["a shipped order without a shipment", row(shipped, { shipmentId: null }), "shipmentId"],
    ["a cancelled order without a reason", row(cancelledFromPending, { cancelReason: null }), "cancelReason"],
    ["a cancelled order with an unknown reason", row(cancelledFromPending, { cancelReason: "bored" }), "cancelReason"],
    ["a cancelled order with an unknown origin", row(cancelledFromPending, { cancelledFrom: "paid" }), "cancelledFrom"],
    ["an order cancelled from reserved that lost its holds", row(cancelledFromReserved, { holdIds: [] }), "do not match cancelledFrom"],
    ["an order cancelled from pending that has holds", row(cancelledFromPending, { holdIds: [...holds] }), "do not match cancelledFrom"],
    ["a cancelled order that has a charge", row(cancelledFromPending, { chargeId: charge }), "chargeId must be empty"],
    ["an empty id", row(pending, { id: "" }), "OrderId"],
    ["an empty hold id", row(reserved, { holdIds: [""] }), "HoldId"],
    ["a negative total", row(pending, { totalCents: -1 }), "Cents"],
    ["a fractional total", row(pending, { totalCents: 1.5 }), "Cents"],
    ["lines that are not an array", row(pending, { lines: {} }), "lines: expected an array"],
    ["no lines", row(pending, { lines: [] }), "at least one line"],
    ["a line that is not an object", row(pending, { lines: [7] }), "lines[0]: expected an object"],
    ["a line with a blank sku", row(pending, { lines: [{ sku: "", quantity: 1, unitPriceCents: 1 }] }), "lines[0].sku"],
    ["a line with a string quantity", row(pending, { lines: [{ sku: "a", quantity: "1", unitPriceCents: 1 }] }), "lines[0].quantity"],
    ["a line with zero quantity", row(pending, { lines: [{ sku: "a", quantity: 0, unitPriceCents: 1 }] }), "at least one unit"],
    ["a line without a price", row(pending, { lines: [{ sku: "a", quantity: 1 }] }), "lines[0].unitPriceCents"],
  ])("reports %s as corrupt", (_name, stored, reason) => {
    const error = corruption(stored)
    expect(error).toMatchObject({ tag: "CorruptRow", table: "orders" })
    expect(error?.reason).toContain(reason)
  })

  it("keys the corruption by the stored id even when the id itself is invalid", () => {
    expect(corruption(row(pending, { id: "" }))).toMatchObject({ key: "" })
  })
})
