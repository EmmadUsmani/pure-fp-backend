import { drive, type Request } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { fakeBackend } from "../orders/fakeBackend.fixtures.ts"
import { cancelledFromPending, lines, o1, orderId, pending, shipped, total } from "../orders/orders.fixtures.ts"
import { SignalCheckout, StartCheckout } from "./requests.pure.ts"
import { cancelOrder, placeOrder } from "./workflows.pure.ts"

const types = (requests: readonly Request[]) => requests.map((request) => request.type)

describe("orders.place", () => {
  it("allocates an id, decides and saves a pending order", () => {
    const backend = fakeBackend()
    const { output } = drive(placeOrder, { lines }, backend.respond)
    expect(output).toEqual({
      ok: true,
      value: { id: "order-1", lines, totalCents: total, status: "pending" },
    })
    expect(types(backend.requests)).toEqual(["framework/NewId", "orders/Load", "orders/Save", "checkout/Start"])
    expect(backend.store.get("order-1")?.version).toBe(1)
  })

  it("starts the checkout of the saved order, after saving it", () => {
    const backend = fakeBackend()
    drive(placeOrder, { lines }, backend.respond)
    expect(backend.requests.at(-1)).toEqual(StartCheckout.make({ orderId: orderId("order-1") }))
  })

  it("reports Unavailable when the checkout cannot be started, although the order is saved", () => {
    const backend = fakeBackend({ unavailable: ["checkout/Start"] })
    const { output } = drive(placeOrder, { lines }, backend.respond)
    expect(output).toMatchObject({ ok: false, error: { tag: "Unavailable", requestType: "checkout/Start" } })
    expect(backend.store.get("order-1")?.version).toBe(1)
  })

  it("reports a domain error without saving", () => {
    const backend = fakeBackend()
    const { output } = drive(placeOrder, { lines: [] }, backend.respond)
    expect(output).toEqual({ ok: false, error: { tag: "EmptyOrder" } })
    expect(types(backend.requests)).not.toContain("orders/Save")
    expect(types(backend.requests)).not.toContain("checkout/Start")
  })

  it("returns an invalid id as an error value", () => {
    const { output } = drive(placeOrder, { lines }, (request) =>
      request.type === "framework/NewId" ? { ok: true, value: "" } : { ok: true, value: {} },
    )
    expect(output).toEqual({ ok: false, error: { tag: "InvalidValue", kind: "OrderId", value: "" } })
  })

  it("propagates Unavailable from NewId", () => {
    const backend = fakeBackend({ unavailable: ["framework/NewId"] })
    const { output } = drive(placeOrder, { lines }, backend.respond)
    expect(output).toMatchObject({ ok: false, error: { tag: "Unavailable", requestType: "framework/NewId" } })
  })
})

describe("orders.cancel", () => {
  it("cancels a pending order and saves the new version", () => {
    const backend = fakeBackend({ orders: [pending] })
    const { output } = drive(cancelOrder, { orderId: o1, reason: "customer" }, backend.respond)
    expect(output).toEqual({ ok: true, value: cancelledFromPending })
    expect(backend.store.get(o1)).toEqual({ order: cancelledFromPending, version: 2 })
  })

  it("then tells the order's checkout that it was cancelled", () => {
    const backend = fakeBackend({ orders: [pending] })
    drive(cancelOrder, { orderId: o1, reason: "customer" }, backend.respond)
    expect(types(backend.requests)).toEqual(["orders/Load", "orders/Save", "checkout/Signal"])
    expect(backend.requests.at(-1)).toEqual(SignalCheckout.make({ orderId: o1, signal: "order.cancelled", payload: {} }))
  })

  it("does not signal a cancel the order refused", () => {
    const backend = fakeBackend({ orders: [shipped] })
    const { output } = drive(cancelOrder, { orderId: o1, reason: "customer" }, backend.respond)
    expect(output).toMatchObject({ ok: false, error: { tag: "InvalidTransition" } })
    expect(types(backend.requests)).toEqual(["orders/Load"])
  })

  it("reports Unavailable when the signal cannot be delivered, so the caller retries", () => {
    const backend = fakeBackend({ orders: [pending], unavailable: ["checkout/Signal"] })
    const { output } = drive(cancelOrder, { orderId: o1, reason: "customer" }, backend.respond)
    expect(output).toMatchObject({ ok: false, error: { tag: "Unavailable", requestType: "checkout/Signal" } })
  })

  it("is idempotent: cancelling again saves nothing and signals again", () => {
    const backend = fakeBackend({ orders: [cancelledFromPending] })
    const { output } = drive(cancelOrder, { orderId: o1, reason: "customer" }, backend.respond)
    expect(output).toEqual({ ok: true, value: cancelledFromPending })
    expect(types(backend.requests)).toEqual(["orders/Load", "checkout/Signal"])
  })

  it("reports OrderNotFound", () => {
    const backend = fakeBackend()
    const { output } = drive(cancelOrder, { orderId: o1, reason: "customer" }, backend.respond)
    expect(output).toEqual({ ok: false, error: { tag: "OrderNotFound" } })
  })
})
