import { describe, expect, it } from "vitest"
import { createDurableWorker, createWebApp, memoryBackend, parseConfig, startApp } from "../../../app/roles/index.ts"
import type { Order } from "../../../core/orders/index.ts"
import { sku } from "../../core/orders/fixtures.ts"

const skuA = sku("sku-a")
const skuB = sku("sku-b")

const stock = [
  { sku: "sku-a", quantity: 5 },
  { sku: "sku-b", quantity: 5 },
] as const

const lines = [
  { sku: "sku-a", quantity: 2, unitPriceCents: 500 },
  { sku: "sku-b", quantity: 1, unitPriceCents: 250 },
]

type Inspected = {
  readonly status: string
  readonly waitingForSignals?: readonly string[]
  readonly output?: { readonly ok: boolean; readonly error?: { readonly tag: string } }
  readonly steps: readonly { readonly type: string; readonly items?: readonly string[] }[]
}

/** The web application and a worker over one in-memory backend, driven the way a client and the worker loop would. */
const setup = async () => {
  const backend = memoryBackend()
  const app = await createWebApp(backend, { seed: parseSeed() })
  const worker = createDurableWorker(backend)
  const send = (method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      }),
    )
  const place = async (): Promise<Order> => (await (await send("POST", "/orders", { lines })).json()) as Order
  const order = async (id: string) => (await (await send("GET", `/orders/${id}`)).json()) as Order & { readonly chargeId?: string }
  const checkout = async (id: string) => (await (await send("GET", `/workflows/checkout:${id}`)).json()) as Inspected
  return { backend, worker, send, place, order, checkout }
}

const parseSeed = () => {
  const config = parseConfig([], { PFB_SEED_STOCK: stock.map(({ sku, quantity }) => `${sku}=${quantity}`).join(",") })
  if (!config.ok) throw new Error(config.error)
  return config.value.seedStock
}

const captures = (inspected: Inspected) => inspected.steps.filter((step) => step.type === "payments/Capture")

describe("the application in memory: HTTP, durable checkout and worker", () => {
  it("stocks the configured SKUs once", async () => {
    const { backend } = await setup()
    expect([...backend.stock.snapshot().values()].map(({ item }) => [item.sku, item.onHand])).toEqual([
      ["sku-a", 5],
      ["sku-b", 5],
    ])
  })

  it("places an order, parks the checkout on the payment, and pays the order once the webhook arrives", async () => {
    const { backend, worker, send, place, order, checkout } = await setup()

    const placed = await place()
    expect(await checkout(placed.id)).toMatchObject({ status: "running", steps: [] })

    await worker.runOnce()
    const parked = await checkout(placed.id)
    expect(parked).toMatchObject({ status: "waiting", waitingForSignals: ["payment.authorized", "order.cancelled"] })
    expect(parked.steps.flatMap((step) => step.items ?? [])).toEqual(["inventory/Load", "inventory/Load", "inventory/Save", "inventory/Save"])
    expect(await order(placed.id)).toMatchObject({ status: "reserved", holdIds: [`${placed.id}:sku-a`, `${placed.id}:sku-b`] })
    expect(backend.stock.snapshot().get(skuA)?.item.holds).toHaveLength(1)

    const webhook = await send("POST", "/payments/webhook", { orderId: placed.id, authorizationId: "auth-1" })
    expect(webhook.status).toBe(202)
    await worker.runOnce()

    const done = await checkout(placed.id)
    expect(done).toMatchObject({ status: "completed", output: { ok: true } })
    expect(captures(done)).toHaveLength(1)
    expect(await order(placed.id)).toMatchObject({ status: "paid", chargeId: "charge-1" })
    expect(backend.charges()).toEqual([expect.objectContaining({ chargeId: "charge-1", authorizationId: "auth-1", amountCents: 1250 })])
    expect(backend.stock.snapshot().get(skuA)?.item).toMatchObject({ onHand: 3, holds: [] })
  })

  it("a second worker run changes nothing once the checkout has completed", async () => {
    const { backend, worker, send, place, checkout } = await setup()
    const placed = await place()
    await worker.runOnce()
    await send("POST", "/payments/webhook", { orderId: placed.id, authorizationId: "auth-1" })
    await worker.runOnce()
    const before = await checkout(placed.id)

    expect(await worker.runOnce()).toBe(0)

    expect(await checkout(placed.id)).toEqual(before)
    expect(backend.charges()).toHaveLength(1)
  })

  it("cancelling while the checkout waits ends it, cancels the order and releases the holds", async () => {
    const { backend, worker, send, place, order, checkout } = await setup()
    const placed = await place()
    await worker.runOnce()
    expect(backend.stock.snapshot().get(skuA)?.item.holds).toHaveLength(1)

    const cancelled = await send("POST", `/orders/${placed.id}/cancel`, { reason: "customer" })
    expect(cancelled.status).toBe(200)
    await worker.runOnce()

    expect(await checkout(placed.id)).toMatchObject({ status: "completed", output: { ok: false, error: { tag: "CancelledByCustomer" } } })
    expect(await order(placed.id)).toMatchObject({ status: "cancelled", reason: "customer" })
    for (const sku of [skuA, skuB]) {
      expect(backend.stock.snapshot().get(sku)?.item).toMatchObject({ onHand: 5, holds: [] })
    }
    expect(backend.charges()).toEqual([])
  })

  it("a webhook after the cancel does not pay the order", async () => {
    const { backend, worker, send, place, order, checkout } = await setup()
    const placed = await place()
    await worker.runOnce()
    await send("POST", `/orders/${placed.id}/cancel`, { reason: "customer" })
    await send("POST", "/payments/webhook", { orderId: placed.id, authorizationId: "auth-1" })
    await worker.runOnce()

    expect(await checkout(placed.id)).toMatchObject({ status: "completed", output: { ok: false } })
    expect(await order(placed.id)).toMatchObject({ status: "cancelled" })
    expect(backend.charges()).toEqual([])
  })

  it("an authorization the provider declines cancels the order and releases the holds", async () => {
    const { backend, worker, send, place, order, checkout } = await setup()
    const placed = await place()
    await worker.runOnce()
    await send("POST", "/payments/webhook", { orderId: placed.id, authorizationId: "decline-1" })
    await worker.runOnce()

    expect(await checkout(placed.id)).toMatchObject({ status: "completed", output: { ok: false, error: { tag: "PaymentDeclined" } } })
    expect(await order(placed.id)).toMatchObject({ status: "cancelled", reason: "paymentFailed" })
    expect(backend.stock.snapshot().get(skuA)?.item).toMatchObject({ onHand: 5, holds: [] })
  })

  it("an order for more than the stock cancels itself", async () => {
    const { worker, send, order, checkout } = await setup()
    const placed = (await (await send("POST", "/orders", { lines: [{ sku: "sku-a", quantity: 6, unitPriceCents: 100 }] })).json()) as Order
    await worker.runOnce()

    expect(await checkout(placed.id)).toMatchObject({ status: "completed", output: { ok: false, error: { tag: "OutOfStock" } } })
    expect(await order(placed.id)).toMatchObject({ status: "cancelled", reason: "outOfStock" })
  })
})

describe("startApp in memory", () => {
  it("serves HTTP on the configured port, runs the worker in the background and stops cleanly", async () => {
    const config = parseConfig([], { PORT: "0", PFB_SEED_STOCK: "sku-a=5,sku-b=5" })
    if (!config.ok) throw new Error(config.error)
    const running = await startApp(config.value)
    try {
      const base = `http://127.0.0.1:${running.webPort}`
      const placed = (await (await fetch(`${base}/orders`, { method: "POST", body: JSON.stringify({ lines }) })).json()) as Order
      await fetch(`${base}/payments/webhook`, { method: "POST", body: JSON.stringify({ orderId: placed.id, authorizationId: "auth-1" }) })
      const paid = await waitFor(async () => {
        const fetched = (await (await fetch(`${base}/orders/${placed.id}`)).json()) as Order
        return fetched.status === "paid" ? fetched : undefined
      })
      expect(paid.status).toBe("paid")
    } finally {
      await running.stop()
    }
  })
})

const waitFor = async <A>(check: () => Promise<A | undefined>, attempts = 100): Promise<A> => {
  const found = await check()
  if (found !== undefined) return found
  if (attempts <= 1) throw new Error("timed out waiting")
  await new Promise((resolve) => setTimeout(resolve, 50))
  return waitFor(check, attempts - 1)
}
