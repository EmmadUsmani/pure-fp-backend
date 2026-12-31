import { describe, expect, it } from "vitest"
import { memoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import { dbOrderStore } from "../orders/index.ts"
import { dbStockStore } from "../inventory/index.ts"
import { checkoutHandlers } from "./runtime.ts"
import { outboxEventId } from "@pure-fp-backend/framework/outbox"
import { processedRequests } from "@pure-fp-backend/framework/dedup"
import { query } from "@pure-fp-backend/framework/db"
import { combineHandlers, runEphemeral } from "@pure-fp-backend/framework/runtime"
import { cancelOrder, placeOrder } from "./workflows.pure.ts"
import { lines, total } from "../orders/orders.fixtures.ts"
import { orderRows, outboxRows } from "../../app/testkit/rows.fixtures.ts"
import { useDatabase } from "../../app/testkit/database.fixtures.ts"

const database = useDatabase()
const handlers = combineHandlers(dbOrderStore(database), dbStockStore(database), checkoutHandlers(memoryWorkflowStore()))

describe("placeOrder and cancelOrder against the Postgres adapters", () => {
  it("places and cancels an order, leaving its row and its events in the outbox", async () => {
    const placedRun = await runEphemeral(placeOrder, { lines }, { handlers, workflowId: "place-1" })
    if (!placedRun.ok || !placedRun.output.ok) throw new Error(`place failed: ${JSON.stringify(placedRun)}`)
    const { id } = placedRun.output.value
    expect(placedRun.output.value).toMatchObject({ status: "pending", lines, totalCents: total })

    const cancelledRun = await runEphemeral(cancelOrder, { orderId: id, reason: "customer" }, { handlers, workflowId: "cancel-1" })
    expect(cancelledRun).toMatchObject({ ok: true, output: { ok: true, value: { id, status: "cancelled", reason: "customer" } } })

    expect(await orderRows(database)).toEqual([
      {
        id,
        status: "cancelled",
        lines,
        totalCents: total,
        holdIds: [],
        chargeId: null,
        shipmentId: null,
        cancelReason: "customer",
        cancelledFrom: "pending",
        version: 2,
      },
    ])
    // NewId is step 0, Load step 1, Save step 2 of the place run; Load 0 and Save 1 of the cancel run.
    expect(await outboxRows(database)).toMatchObject([
      { id: outboxEventId("place-1/2", 0), aggregatetype: "order", aggregateid: id, type: "OrderPlaced", payload: { orderId: id, lines, totalCents: total } },
      { id: outboxEventId("cancel-1/1", 0), aggregatetype: "order", aggregateid: id, type: "OrderCancelled", payload: { reason: "customer" } },
    ])
  })

  it("replays a retried run with the same workflow id without a second order or event", async () => {
    const first = await runEphemeral(placeOrder, { lines }, { handlers, workflowId: "place-1" })
    const retried = await runEphemeral(placeOrder, { lines }, { handlers, workflowId: "place-1" })

    expect(retried).toEqual(first)
    expect(await orderRows(database)).toHaveLength(1)
    expect(await outboxRows(database)).toHaveLength(1)
    expect(await database.transaction((tx) => tx.rows(query.select().from(processedRequests)))).toHaveLength(2)
  })

  it("answers a cancel for an order that does not exist with OrderNotFound and writes nothing", async () => {
    const result = await runEphemeral(
      cancelOrder,
      { orderId: "missing" as Parameters<typeof cancelOrder.body>[0]["orderId"], reason: "customer" },
      { handlers, workflowId: "cancel-1" },
    )

    expect(result).toMatchObject({ ok: true, output: { ok: false, error: { tag: "OrderNotFound" } } })
    expect(await orderRows(database)).toEqual([])
    expect(await outboxRows(database)).toEqual([])
  })
})
