import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { cancel } from "../../../core/orders/index.ts"
import { cancelOrder, getOrder, handleOrderCommand, placeOrder } from "../../../core/orders/index.ts"
import { SignalCheckout, StartCheckout } from "../../../core/checkout/index.ts"
import { drive, defineWorkflow, type Request } from "../../../core/workflow/index.ts"
import type { Command } from "../../../core/orders/index.ts"
import { fakeBackend, type SaveScript } from "./fakeBackend.ts"
import { cancelledFromPending, lines, o1, orderId, pending, shipped, total } from "./fixtures.ts"

const types = (requests: readonly Request[]) => requests.map((request) => request.type)

const handle = defineWorkflow({ name: "test.handle" }, (input: { readonly command: Command }) =>
  handleOrderCommand(o1, input.command),
)
const cancelCommand: Command = { type: "CancelOrder", reason: "customer" }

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

describe("orders.get", () => {
  it("returns the stored order", () => {
    const backend = fakeBackend({ orders: [pending] })
    expect(drive(getOrder, { orderId: o1 }, backend.respond).output).toEqual({ ok: true, value: pending })
  })

  it("reports OrderNotFound", () => {
    const backend = fakeBackend()
    expect(drive(getOrder, { orderId: o1 }, backend.respond).output).toEqual({
      ok: false,
      error: { tag: "OrderNotFound" },
    })
  })

  it("propagates Unavailable", () => {
    const backend = fakeBackend({ unavailable: ["orders/Load"] })
    expect(drive(getOrder, { orderId: o1 }, backend.respond).output).toMatchObject({
      ok: false,
      error: { tag: "Unavailable", requestType: "orders/Load" },
    })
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

describe("handleOrderCommand", () => {
  it("retries a version conflict by reloading and deciding again", () => {
    const backend = fakeBackend({
      orders: [pending],
      saves: ["conflict"],
      onConflict: (store) => store.set(o1, { order: cancel(pending, "outOfStock"), version: 2 }),
    })
    const { output } = drive(handle, { command: cancelCommand }, backend.respond)
    expect(output).toEqual({ ok: true, value: cancel(pending, "outOfStock") })
    expect(types(backend.requests)).toEqual(["orders/Load", "orders/Save", "orders/Load"])
  })

  it("saves again with the reloaded version when the retry still has work to do", () => {
    const backend = fakeBackend({
      orders: [pending],
      saves: ["conflict"],
      onConflict: (store) => store.set(o1, { order: pending, version: 5 }),
    })
    const { output, history } = drive(handle, { command: cancelCommand }, backend.respond)
    expect(output).toEqual({ ok: true, value: cancelledFromPending })
    expect(types(history.map((entry) => entry.request))).toEqual([
      "orders/Load",
      "orders/Save",
      "orders/Load",
      "orders/Save",
    ])
    expect(backend.store.get(o1)?.version).toBe(6)
  })

  it("gives up with TooMuchContention after three conflicts", () => {
    const backend = fakeBackend({ orders: [pending], saves: ["conflict", "conflict", "conflict", "ok"] })
    const { output } = drive(handle, { command: cancelCommand }, backend.respond)
    expect(output).toEqual({ ok: false, error: { tag: "TooMuchContention" } })
    expect(types(backend.requests).filter((type) => type === "orders/Save")).toHaveLength(3)
  })

  it("propagates Unavailable from a save without retrying", () => {
    const backend = fakeBackend({ orders: [pending], saves: ["unavailable"] })
    const { output } = drive(handle, { command: cancelCommand }, backend.respond)
    expect(output).toMatchObject({ ok: false, error: { tag: "Unavailable", requestType: "orders/Save" } })
    expect(types(backend.requests)).toEqual(["orders/Load", "orders/Save"])
  })

  it("never saves more than three times and succeeds only if a save succeeded", async () => {
    const script = fc.array(fc.constantFrom<SaveScript>("ok", "conflict", "unavailable"), { maxLength: 6 })
    await fc.assert(
      fc.property(script, (saves) => {
        const backend = fakeBackend({ orders: [pending], saves })
        const { output, history } = drive(handle, { command: cancelCommand }, backend.respond)
        const saveRequests = history.filter((entry) => entry.request.type === "orders/Save")
        const firstSettled = Array.from({ length: 3 }, (_, index) => saves[index] ?? "ok").find(
          (outcome) => outcome !== "conflict",
        )
        expect(saveRequests.length).toBeLessThanOrEqual(3)
        expect(output.ok).toBe(firstSettled === "ok")
        if (output.ok) expect(saveRequests.some((entry) => (entry.result as { ok: boolean }).ok)).toBe(true)
        if (firstSettled === undefined) expect(output).toEqual({ ok: false, error: { tag: "TooMuchContention" } })
      }),
    )
  })
})
