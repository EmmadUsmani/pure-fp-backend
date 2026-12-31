import { err, ok } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { createApp } from "@pure-fp-backend/framework/http"
import { combineHandlers, handler, type Handlers } from "@pure-fp-backend/framework/runtime"
import { LoadOrder, SaveOrder } from "../../modules/orders/index.pure.ts"
import { routes } from "./routes.ts"
import { invoke } from "../../shared/invoke.fixtures.ts"
import { shipped } from "../../modules/orders/orders.fixtures.ts"
import { json, lines, queuedSignals, setup } from "./http.fixtures.ts"

describe("order routes", () => {
  it("places, reads, cancels and reads an order", async () => {
    const { send } = setup()

    const placed = await send("POST", "/orders", { lines })
    expect(placed.status).toBe(201)
    const order = await json(placed)
    expect(order).toMatchObject({ status: "pending", totalCents: 1250, lines })

    const fetched = await send("GET", `/orders/${order.id}`)
    expect(fetched.status).toBe(200)
    expect(await fetched.json()).toEqual(order)

    const cancelled = await send("POST", `/orders/${order.id}/cancel`, { reason: "customer" })
    expect(cancelled.status).toBe(200)
    expect(await cancelled.json()).toMatchObject({ id: order.id, status: "cancelled", reason: "customer" })

    expect(await json(await send("GET", `/orders/${order.id}`))).toMatchObject({ status: "cancelled" })
  })

  it("starts the durable checkout of a placed order, once, under a name derived from the order", async () => {
    const { send, workflows } = setup()
    const order = await json(await send("POST", "/orders", { lines }))
    expect(await workflows.load(`checkout:${order.id}`)).toMatchObject({
      instance: { name: "checkout", status: "running", input: { orderId: order.id } },
      history: [],
    })
  })

  it("starts no checkout for an order the domain refuses", async () => {
    const { send, workflows } = setup()
    await send("POST", "/orders", { lines: [] })
    expect(await workflows.claim("probe", 0, 1_000, 10)).toEqual([])
  })

  it("tells the checkout when the order is cancelled", async () => {
    const { send, workflows } = setup()
    const order = await json(await send("POST", "/orders", { lines }))
    await send("POST", `/orders/${order.id}/cancel`, { reason: "customer" })
    expect(queuedSignals(workflows, `checkout:${order.id}`)).toEqual([{ signal: "order.cancelled", payload: {} }])
  })

  it("does not signal the checkout of an order that cannot be cancelled", async () => {
    const { orders, send, workflows } = setup()
    await invoke(orders.handlers, SaveOrder, { order: shipped, expectedVersion: 0, events: [] })
    await send("POST", `/orders/${shipped.id}/cancel`, { reason: "customer" })
    expect(queuedSignals(workflows, `checkout:${shipped.id}`)).toEqual([])
  })

  it("cancelling twice is idempotent", async () => {
    const { send } = setup()
    const order = await json(await send("POST", "/orders", { lines }))
    const first = await send("POST", `/orders/${order.id}/cancel`, { reason: "customer" })
    const second = await send("POST", `/orders/${order.id}/cancel`, { reason: "customer" })
    expect([first.status, second.status]).toEqual([200, 200])
    expect(await second.json()).toMatchObject({ status: "cancelled" })
  })

  it("answers 404 for an unknown order on get and cancel", async () => {
    const { send } = setup()
    const get = await send("GET", "/orders/missing")
    expect(get.status).toBe(404)
    expect(await get.json()).toEqual({ error: "OrderNotFound" })
    expect((await send("POST", "/orders/missing/cancel", { reason: "customer" })).status).toBe(404)
  })

  it("answers 400 with issues for input the domain constructors refuse", async () => {
    const { send } = setup()
    const invalidBodies = [
      undefined,
      {},
      { lines: [{ sku: "", quantity: 1, unitPriceCents: 100 }] },
      { lines: [{ sku: "sku-a", quantity: -1, unitPriceCents: 100 }] },
      { lines: [{ sku: "sku-a", quantity: 1.5, unitPriceCents: 100 }] },
      { lines: [{ sku: "sku-a", quantity: "1", unitPriceCents: 100 }] },
    ]
    for (const body of invalidBodies) {
      const response = await send("POST", "/orders", body)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: "InvalidInput" })
    }
    const badReason = await send("POST", "/orders/o-1/cancel", { reason: "boredom" })
    expect(badReason.status).toBe(400)
  })

  it("points at the offending field in the issues", async () => {
    const { send } = setup()
    const response = await send("POST", "/orders", { lines: [{ sku: "sku-a", quantity: -1, unitPriceCents: 100 }] })
    const { issues } = (await response.json()) as { readonly issues: readonly { readonly path: readonly unknown[] }[] }
    expect(issues.map((issue) => issue.path)).toEqual([["body", "lines", 0, "quantity"]])
  })

  it("answers 400 for a malformed JSON body", async () => {
    const { app } = setup()
    const response = await app.fetch(new Request("http://localhost/orders", { method: "POST", body: "{oops" }))
    expect(response.status).toBe(400)
  })

  it("answers 422 with the error tag when the domain refuses the order", async () => {
    const { send } = setup()
    const empty = await send("POST", "/orders", { lines: [] })
    expect(empty.status).toBe(422)
    expect(await empty.json()).toEqual({ error: "EmptyOrder" })
    const zero = await send("POST", "/orders", { lines: [{ sku: "sku-a", quantity: 0, unitPriceCents: 100 }] })
    expect(zero.status).toBe(422)
    expect(await zero.json()).toEqual({ error: "InvalidLine" })
  })

  it("answers 409 when the order's state does not allow cancelling", async () => {
    const { orders, send } = setup()
    await invoke(orders.handlers, SaveOrder, { order: shipped, expectedVersion: 0, events: [] })
    const response = await send("POST", `/orders/${shipped.id}/cancel`, { reason: "customer" })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: "InvalidTransition" })
  })
})

describe("order routes under failing storage", () => {
  const fast = { "orders/Load": { baseDelayMillis: 1, maxAttempts: 2 }, "orders/Save": { baseDelayMillis: 1 } }
  const place = (handlers: Handlers) =>
    createApp(routes, { handlers, policies: fast }).fetch(
      new Request("http://localhost/orders", { method: "POST", body: JSON.stringify({ lines }) }),
    )

  it("answers 503 when the store keeps failing", async () => {
    const response = await place(
      handler(LoadOrder, async () => {
        throw new Error("database down")
      }),
    )
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: "Unavailable" })
  })

  it("answers 409 when every save loses the race", async () => {
    const response = await place(
      combineHandlers(
        handler(LoadOrder, async () => ok({ order: undefined, version: 0 })),
        handler(SaveOrder, async () => err({ tag: "VersionConflict", expected: 0, actual: 1 })),
      ),
    )
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: "TooMuchContention" })
  })
})

describe("POST /orders idempotency", () => {
  it("returns the same order for a retry with the same Idempotency-Key, and stores one", async () => {
    const { orders, send } = setup()
    const headers = { "Idempotency-Key": "checkout-1" }
    const first = await send("POST", "/orders", { lines }, headers)
    const retry = await send("POST", "/orders", { lines }, headers)
    expect([first.status, retry.status]).toEqual([201, 201])
    expect(retry.headers.get("x-workflow-id")).toBe("POST /orders checkout-1")
    expect(await json(retry)).toEqual(await json(first))
    expect(orders.snapshot().size).toBe(1)
  })

  it("creates a second order for a different Idempotency-Key", async () => {
    const { orders, send } = setup()
    const first = await json(await send("POST", "/orders", { lines }, { "Idempotency-Key": "checkout-1" }))
    const second = await json(await send("POST", "/orders", { lines }, { "Idempotency-Key": "checkout-2" }))
    expect(second.id).not.toBe(first.id)
    expect(orders.snapshot().size).toBe(2)
  })

  it("creates a new order per request when no key is sent", async () => {
    const { orders, send } = setup()
    await send("POST", "/orders", { lines })
    await send("POST", "/orders", { lines })
    expect(orders.snapshot().size).toBe(2)
  })
})
