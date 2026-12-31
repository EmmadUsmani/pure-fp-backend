import { describe, expect, it } from "vitest"
import { handler } from "@pure-fp-backend/framework/runtime"
import { createApp } from "@pure-fp-backend/framework/http"
import { SignalCheckout } from "../../modules/checkout/index.pure.ts"
import { checkoutRoutes } from "../../modules/checkout/index.ts"
import { json, lines, queuedSignals, setup } from "./http.fixtures.ts"

describe("POST /payments/webhook", () => {
  it("answers 202 and wakes the order's checkout with the authorization", async () => {
    const { send, workflows } = setup()
    const order = await json(await send("POST", "/orders", { lines }))

    const response = await send("POST", "/payments/webhook", { orderId: order.id, authorizationId: "auth-1" })

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ accepted: true })
    expect(queuedSignals(workflows, `checkout:${order.id}`)).toEqual([
      { signal: "payment.authorized", payload: { authorizationId: "auth-1" } },
    ])
  })

  it.each([
    ["no body", undefined],
    ["no authorization", { orderId: "o-1" }],
    ["an empty authorization", { orderId: "o-1", authorizationId: "" }],
    ["an empty order id", { orderId: "", authorizationId: "auth-1" }],
  ])("answers 400 for %s", async (_name, body) => {
    const { send } = setup()
    const response = await send("POST", "/payments/webhook", body)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: "InvalidInput" })
  })

  it("answers 503 when the signal cannot be delivered, so the provider retries", async () => {
    const calls: unknown[] = []
    const app = createApp(checkoutRoutes, {
      handlers: handler(SignalCheckout, async (payload) => {
        calls.push(payload)
        throw new Error("workflow store down")
      }),
      policies: { "checkout/Signal": { baseDelayMillis: 1, maxAttempts: 2 } },
    })
    const response = await app.fetch(
      new Request("http://localhost/payments/webhook", {
        method: "POST",
        body: JSON.stringify({ orderId: "o-1", authorizationId: "auth-1" }),
      }),
    )
    expect(response.status).toBe(503)
    expect(calls).toHaveLength(2)
  })

  it("accepts a webhook for an order that has no checkout: the signal is dropped", async () => {
    const { send } = setup()
    expect((await send("POST", "/payments/webhook", { orderId: "unknown", authorizationId: "auth-1" })).status).toBe(202)
  })
})

