import { err, ok } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { decide } from "./decide.pure.ts"
import type { Command, Order } from "./types.pure.ts"
import {
  cancelledFromPending,
  cancelledFromReserved,
  cents,
  charge,
  holds,
  line,
  lines,
  o1,
  orderId,
  otherCharge,
  otherHolds,
  otherShipment,
  paid,
  pending,
  reserved,
  shipment,
  shipped,
  total,
} from "./orders.fixtures.ts"

const place = { type: "PlaceOrder", orderId: o1, lines } as const satisfies Command
const reserve = { type: "MarkReserved", holdIds: holds } as const satisfies Command
const pay = { type: "MarkPaid", chargeId: charge } as const satisfies Command
const shipIt = { type: "MarkShipped", shipmentId: shipment } as const satisfies Command
const cancelIt = { type: "CancelOrder", reason: "customer" } as const satisfies Command

const invalidTransition = (from: Order["status"], command: Command["type"]) =>
  err({ tag: "InvalidTransition", from, command })

describe("decide PlaceOrder", () => {
  it("places a new order with the computed total", () => {
    expect(decide(undefined, place)).toEqual(ok([{ type: "OrderPlaced", orderId: o1, lines, totalCents: total }]))
  })

  it("is idempotent when the same order is placed again, whatever its status", () => {
    for (const state of [pending, reserved, paid, shipped, cancelledFromPending]) {
      expect(decide(state, place)).toEqual(ok([]))
    }
  })

  it("rejects an existing order placed again with different lines or a different id", () => {
    const differentLines = { ...place, lines: [line("sku-a", 3, 500)] }
    expect(decide(pending, differentLines)).toEqual(err({ tag: "OrderAlreadyExists" }))
    expect(decide(pending, { ...place, orderId: orderId("o-2") })).toEqual(err({ tag: "OrderAlreadyExists" }))
  })

  it("rejects an order without lines", () => {
    expect(decide(undefined, { ...place, lines: [] })).toEqual(err({ tag: "EmptyOrder" }))
  })

  it("rejects a zero-quantity line and reports its index", () => {
    const zero = { ...place, lines: [line("sku-a", 1, 100), line("sku-b", 0, 100)] }
    expect(decide(undefined, zero)).toEqual(err({ tag: "InvalidLine", index: 1, reason: "zeroQuantity" }))
  })

  it("rejects a repeated sku and reports the second occurrence", () => {
    const duplicate = { ...place, lines: [line("sku-a", 1, 100), line("sku-b", 1, 100), line("sku-a", 2, 100)] }
    expect(decide(undefined, duplicate)).toEqual(err({ tag: "InvalidLine", index: 2, reason: "duplicateSku" }))
  })

  it("rejects a total that is not a safe integer", () => {
    const huge = Number.MAX_SAFE_INTEGER
    expect(decide(undefined, { ...place, lines: [line("sku-a", 2, huge)] })).toEqual(err({ tag: "TotalOverflow" }))
    expect(decide(undefined, { ...place, lines: [line("sku-a", 1, huge), line("sku-b", 1, 1)] })).toEqual(
      err({ tag: "TotalOverflow" }),
    )
  })

  it("accepts a total of exactly the largest safe integer", () => {
    const result = decide(undefined, { ...place, lines: [line("sku-a", 1, Number.MAX_SAFE_INTEGER)] })
    expect(result).toEqual(
      ok([
        {
          type: "OrderPlaced",
          orderId: o1,
          lines: [line("sku-a", 1, Number.MAX_SAFE_INTEGER)],
          totalCents: cents(Number.MAX_SAFE_INTEGER),
        },
      ]),
    )
  })
})

describe("decide on a missing order", () => {
  it.each([reserve, pay, shipIt, cancelIt])("answers OrderNotFound to $type", (command) => {
    expect(decide(undefined, command)).toEqual(err({ tag: "OrderNotFound" }))
  })
})

describe("decide MarkReserved", () => {
  it("reserves a pending order", () => {
    expect(decide(pending, reserve)).toEqual(ok([{ type: "OrderReserved", holdIds: holds }]))
  })

  it("is idempotent for the same holds and conflicts for different ones", () => {
    expect(decide(reserved, reserve)).toEqual(ok([]))
    expect(decide(reserved, { ...reserve, holdIds: otherHolds })).toEqual(
      err({ tag: "ConflictingCommand", command: "MarkReserved" }),
    )
  })

  it("is an invalid transition from paid, shipped and cancelled", () => {
    expect(decide(paid, reserve)).toEqual(invalidTransition("paid", "MarkReserved"))
    expect(decide(shipped, reserve)).toEqual(invalidTransition("shipped", "MarkReserved"))
    expect(decide(cancelledFromPending, reserve)).toEqual(invalidTransition("cancelled", "MarkReserved"))
  })
})

describe("decide MarkPaid", () => {
  it("pays a reserved order", () => {
    expect(decide(reserved, pay)).toEqual(ok([{ type: "OrderPaid", chargeId: charge }]))
  })

  it("is idempotent for the same charge once paid or shipped, and conflicts for a different one", () => {
    expect(decide(paid, pay)).toEqual(ok([]))
    expect(decide(shipped, pay)).toEqual(ok([]))
    const conflict = err({ tag: "ConflictingCommand", command: "MarkPaid" })
    expect(decide(paid, { ...pay, chargeId: otherCharge })).toEqual(conflict)
    expect(decide(shipped, { ...pay, chargeId: otherCharge })).toEqual(conflict)
  })

  it("is an invalid transition from pending and cancelled", () => {
    expect(decide(pending, pay)).toEqual(invalidTransition("pending", "MarkPaid"))
    expect(decide(cancelledFromReserved, pay)).toEqual(invalidTransition("cancelled", "MarkPaid"))
  })
})

describe("decide MarkShipped", () => {
  it("ships a paid order", () => {
    expect(decide(paid, shipIt)).toEqual(ok([{ type: "OrderShipped", shipmentId: shipment }]))
  })

  it("is idempotent for the same shipment and conflicts for a different one", () => {
    expect(decide(shipped, shipIt)).toEqual(ok([]))
    expect(decide(shipped, { ...shipIt, shipmentId: otherShipment })).toEqual(
      err({ tag: "ConflictingCommand", command: "MarkShipped" }),
    )
  })

  it("is an invalid transition from pending, reserved and cancelled", () => {
    expect(decide(pending, shipIt)).toEqual(invalidTransition("pending", "MarkShipped"))
    expect(decide(reserved, shipIt)).toEqual(invalidTransition("reserved", "MarkShipped"))
    expect(decide(cancelledFromReserved, shipIt)).toEqual(invalidTransition("cancelled", "MarkShipped"))
  })
})

describe("decide CancelOrder", () => {
  it("cancels a pending or reserved order", () => {
    expect(decide(pending, cancelIt)).toEqual(ok([{ type: "OrderCancelled", reason: "customer" }]))
    expect(decide(reserved, { type: "CancelOrder", reason: "paymentTimeout" })).toEqual(
      ok([{ type: "OrderCancelled", reason: "paymentTimeout" }]),
    )
  })

  it("is idempotent on a cancelled order, whatever the reason", () => {
    expect(decide(cancelledFromPending, cancelIt)).toEqual(ok([]))
    expect(decide(cancelledFromPending, { type: "CancelOrder", reason: "paymentFailed" })).toEqual(ok([]))
  })

  it("is an invalid transition from paid and shipped", () => {
    expect(decide(paid, cancelIt)).toEqual(invalidTransition("paid", "CancelOrder"))
    expect(decide(shipped, cancelIt)).toEqual(invalidTransition("shipped", "CancelOrder"))
  })
})
