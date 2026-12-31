import { describe, expect, it } from "vitest"
import { json, lines, setup } from "./http.fixtures.ts"

describe("GET /workflows/:id", () => {
  it("shows a started checkout that has not run yet", async () => {
    const { send } = setup()
    const order = await json(await send("POST", "/orders", { lines }))

    const response = await send("GET", `/workflows/checkout:${order.id}`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      workflowId: `checkout:${order.id}`,
      name: "checkout",
      status: "running",
      historyLength: 0,
      steps: [],
    })
  })

  it("lists the recorded steps by type, and the types of a parallel step's items", async () => {
    const { send, workflows } = setup()
    const order = await json(await send("POST", "/orders", { lines }))
    const id = `checkout:${order.id}`
    await workflows.append(id, { path: "0", request: { type: "orders/Load", payload: { orderId: order.id } }, result: { ok: true, value: {} } }, 0)
    await workflows.append(
      id,
      {
        path: "1",
        request: { type: "framework/All", payload: { requests: [{ type: "inventory/Load", payload: {} }, { type: "inventory/Save", payload: {} }] } },
        result: { ok: true, value: [] },
      },
      1,
    )
    await workflows.setStatus(id, { status: "waiting", waiting: { kind: "signal", signals: ["payment.authorized", "order.cancelled"] } })

    const body = await (await send("GET", `/workflows/${id}`)).json()

    expect(body).toEqual({
      workflowId: id,
      name: "checkout",
      status: "waiting",
      waitingForSignals: ["payment.authorized", "order.cancelled"],
      historyLength: 2,
      steps: [
        { path: "0", type: "orders/Load" },
        { path: "1", type: "framework/All", items: ["inventory/Load", "inventory/Save"] },
      ],
    })
  })

  it("never shows a step's payload or result", async () => {
    const { send, workflows } = setup()
    const order = await json(await send("POST", "/orders", { lines }))
    const id = `checkout:${order.id}`
    await workflows.append(id, { path: "0", request: { type: "payments/Capture", payload: { authorizationId: "secret-auth" } }, result: { ok: true, value: "secret" } }, 0)
    expect(JSON.stringify(await (await send("GET", `/workflows/${id}`)).json())).not.toContain("secret")
  })

  it("answers 404 for an unknown instance", async () => {
    const { send } = setup()
    const response = await send("GET", "/workflows/checkout:nope")
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: "WorkflowNotFound" })
  })
})
