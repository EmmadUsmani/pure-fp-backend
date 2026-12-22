import { describe, expect, it } from "vitest"
import { markShipped } from "../../../core/orders/index.ts"
import { drive } from "../../../core/workflow/index.ts"
import { fakeBackend } from "./fakeBackend.ts"
import { cancelledFromPending, o1, otherShipment, paid, pending, shipment, shipped } from "./fixtures.ts"

const input = { orderId: o1, shipmentId: shipment }

describe("orders.markShipped", () => {
  it("ships a paid order and saves it", () => {
    const backend = fakeBackend({ orders: [paid] })
    const { output } = drive(markShipped, input, backend.respond)
    expect(output).toEqual({ ok: true, value: shipped })
    expect(backend.store.get(o1)).toEqual({ order: shipped, version: 2 })
  })

  it("is idempotent: the same shipment again saves nothing", () => {
    const backend = fakeBackend({ orders: [shipped] })
    const { output } = drive(markShipped, input, backend.respond)
    expect(output).toEqual({ ok: true, value: shipped })
    expect(backend.requests.map((request) => request.type)).toEqual(["orders/Load"])
  })

  it("reports a different shipment for an already shipped order as a conflicting command", () => {
    const backend = fakeBackend({ orders: [shipped] })
    const { output } = drive(markShipped, { orderId: o1, shipmentId: otherShipment }, backend.respond)
    expect(output).toEqual({ ok: false, error: { tag: "ConflictingCommand", command: "MarkShipped" } })
  })

  it.each([
    ["pending", pending],
    ["cancelled", cancelledFromPending],
  ])("rejects a %s order as an invalid transition without saving", (status, order) => {
    const backend = fakeBackend({ orders: [order] })
    const { output } = drive(markShipped, input, backend.respond)
    expect(output).toEqual({ ok: false, error: { tag: "InvalidTransition", from: status, command: "MarkShipped" } })
    expect(backend.requests.map((request) => request.type)).not.toContain("orders/Save")
  })

  it("reports an unknown order", () => {
    const { output } = drive(markShipped, input, fakeBackend().respond)
    expect(output).toEqual({ ok: false, error: { tag: "OrderNotFound" } })
  })

  it("reports Unavailable when the store cannot be read", () => {
    const backend = fakeBackend({ unavailable: ["orders/Load"] })
    const { output } = drive(markShipped, input, backend.respond)
    expect(output).toMatchObject({ ok: false, error: { tag: "Unavailable", requestType: "orders/Load" } })
  })
})
