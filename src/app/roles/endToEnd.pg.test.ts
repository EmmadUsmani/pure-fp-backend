import { eq } from "drizzle-orm"
import { afterEach, describe, expect, it } from "vitest"
import { stockHolds, stockItems } from "../../modules/inventory/index.ts"
import { query } from "@pure-fp-backend/framework/db"
import { cleanupProcessedRequests } from "../../modules/maintenance/index.pure.ts"
import { CapturePayment } from "../../modules/payments/index.pure.ts"
import { createDurableWorker, pgBackend } from "./index.ts"
import { chargeRows, databaseUrl, startPgApp, useAppDatabase } from "../testkit/appDatabase.fixtures.ts"
import { orderRows } from "../testkit/rows.fixtures.ts"
import type { WorkflowStore } from "@pure-fp-backend/framework/runtime"

const database = useAppDatabase()

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})
const track = (close: () => Promise<void>) => void closers.push(close)

const stockOf = (sku: string) =>
  database.transaction(async (tx) => ({
    item: (await tx.rows(query.select().from(stockItems).where(eq(stockItems.sku, sku))))[0],
    holds: await tx.rows(query.select().from(stockHolds).where(eq(stockHolds.sku, sku))),
  }))

describe("the application on Postgres: HTTP, durable checkout and worker", () => {
  it("pays an order: reserve, wait for the webhook, capture once, commit", async () => {
    const { worker, place, order, checkout, authorize } = await startPgApp(track)

    const placed = await place()
    await worker.runOnce()
    expect(await checkout(placed.id)).toMatchObject({ status: "waiting" })
    expect((await stockOf("sku-a")).holds).toMatchObject([{ state: "active", quantity: 2 }])
    expect(await order(placed.id)).toMatchObject({ status: "reserved" })

    expect((await authorize(placed.id)).status).toBe(202)
    await worker.runOnce()

    const done = await checkout(placed.id)
    expect(done).toMatchObject({ status: "completed", output: { ok: true } })
    expect(done.steps.filter((step) => step.type === CapturePayment.type)).toHaveLength(1)
    const paid = await order(placed.id)
    expect(paid).toMatchObject({ status: "paid" })
    expect(await chargeRows(database)).toEqual([
      expect.objectContaining({ chargeId: paid.chargeId, authorizationId: "auth-1", orderId: placed.id, amountCents: 1250, refundedAt: null }),
    ])
    expect(await stockOf("sku-a")).toMatchObject({ item: { onHand: 3 }, holds: [{ state: "committed" }] })
  })

  it("cancelling while the checkout waits cancels the order and releases the holds, charging nothing", async () => {
    const { worker, place, order, checkout, send } = await startPgApp(track)
    const placed = await place()
    await worker.runOnce()

    expect((await send("POST", `/orders/${placed.id}/cancel`, { reason: "customer" })).status).toBe(200)
    await worker.runOnce()

    expect(await checkout(placed.id)).toMatchObject({ status: "completed", output: { ok: false, error: { tag: "CancelledByCustomer" } } })
    expect(await order(placed.id)).toMatchObject({ status: "cancelled", reason: "customer" })
    expect(await stockOf("sku-a")).toMatchObject({ item: { onHand: 5 }, holds: [{ state: "released" }] })
    expect(await chargeRows(database)).toEqual([])
  })

  it("a declined authorization refunds nothing because nothing was charged, and cancels the order", async () => {
    const { worker, place, order, authorize } = await startPgApp(track)
    const placed = await place()
    await worker.runOnce()
    await authorize(placed.id, "decline-1")
    await worker.runOnce()

    expect(await order(placed.id)).toMatchObject({ status: "cancelled", reason: "paymentFailed" })
    expect(await chargeRows(database)).toEqual([])
    expect(await stockOf("sku-a")).toMatchObject({ holds: [{ state: "released" }] })
  })

  it("runs the maintenance workflow of a cron tick against the application's database", async () => {
    const { backend, worker } = await startPgApp(track)
    const tick = Date.UTC(2027, 0, 11, 3, 0, 0)
    await backend.workflowStore.create({
      id: "maintenance.cleanupProcessedRequests:2027-01-11T03:00:00.000Z",
      name: cleanupProcessedRequests.name,
      version: cleanupProcessedRequests.version,
      input: { epochMillis: tick },
    })
    await worker.runOnce()
    expect(await backend.workflowStore.load("maintenance.cleanupProcessedRequests:2027-01-11T03:00:00.000Z")).toMatchObject({
      instance: { status: "completed", output: { ok: true, value: expect.any(Number) as number } },
    })
  })

  describe("when the worker dies", () => {
    /** A workflow store whose worker "dies" the moment the capture has been made: the step is never recorded and the lease is never released. */
    const diesAfterCapture = (store: WorkflowStore): WorkflowStore => ({
      ...store,
      append: async (id, entry, expectedLength) => {
        if (entry.request.type === CapturePayment.type) throw new Error("worker died after the capture")
        return store.append(id, entry, expectedLength)
      },
      release: async () => undefined,
    })

    it("another worker takes over after the lease runs out, and the payment is captured once", async () => {
      const leaseMillis = 300
      const logs: string[] = []
      const first = await startPgApp(track, { workerOptions: { owner: "worker-1", leaseMillis, log: (message) => logs.push(message) } })
      const placed = await first.place()
      await first.worker.runOnce()
      await first.authorize(placed.id)

      const doomed = createDurableWorker(
        { ...first.backend, workflowStore: diesAfterCapture(first.backend.workflowStore) },
        { owner: "worker-1", leaseMillis, log: (message) => logs.push(message) },
      )
      expect(await doomed.runOnce()).toBe(0)
      expect(logs.join("\n")).toContain("worker died after the capture")
      expect(await chargeRows(database)).toHaveLength(1)
      expect((await first.checkout(placed.id)).steps.map((step) => step.type)).not.toContain(CapturePayment.type)

      const takeover = pgBackend({ databaseUrl })
      track(() => takeover.close())
      const successor = createDurableWorker(takeover, { owner: "worker-2", leaseMillis })
      expect(await successor.runOnce()).toBe(0)
      await new Promise((resolve) => setTimeout(resolve, leaseMillis + 100))
      expect(await successor.runOnce()).toBe(1)

      const done = await first.checkout(placed.id)
      expect(done).toMatchObject({ status: "completed", output: { ok: true } })
      expect(done.steps.filter((step) => step.type === CapturePayment.type)).toHaveLength(1)
      expect(await chargeRows(database)).toHaveLength(1)
      expect(await first.order(placed.id)).toMatchObject({ status: "paid", chargeId: (await chargeRows(database))[0]?.chargeId })
      expect(await orderRows(database)).toHaveLength(1)
      expect(await stockOf("sku-a")).toMatchObject({ item: { onHand: 3 }, holds: [{ state: "committed" }] })
    })
  })
})
