import { describe, expect, it } from "vitest"
import { createWarehouseConsumer, pgBackend, startApp, warehouseShipments } from "./index.ts"
import {
  eventually,
  exists,
  harness,
  onCleanup,
  orderOf,
  paidOrder,
  url,
  useBrokers,
} from "../../modules/orders/warehouse.fixtures.ts"

useBrokers()

const databaseUrl = process.env.DATABASE_URL ?? "postgres://pfb:pfb@127.0.0.1:55432/pfb"

describe("the warehouse consumer in the application", () => {
  it("marks an order shipped from the application's own consumer", async () => {
    const { topology: names, warehouse } = await harness("role")
    const backend = pgBackend({ databaseUrl })
    onCleanup(() => backend.close())
    const orderId = await paidOrder()
    const consumer = createWarehouseConsumer(backend, { url, exchange: names.exchange, queue: names.queue, retryBackoffMillis: 20 })
    onCleanup(() => consumer.stop())
    await consumer.start()

    await warehouse.dispatch(orderId)

    await eventually(async () => ((await orderOf(orderId)).status === "shipped" ? true : undefined), "the order to be shipped")
  })

  it("starts the consumer role without the warehouse, and keeps going until the warehouse has declared its exchange", async () => {
    if (await exists(warehouseShipments.exchange)) return // someone is running the simulator against this broker
    const app = await startApp({ role: "consumer", port: 0, seedStock: [], databaseUrl, rabbitUrl: url })
    onCleanup(() => app.stop())
    // The real names, so nothing may have been created: the consumer is only waiting.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await exists(warehouseShipments.exchange)).toBe(false)
    expect(await exists(`${warehouseShipments.queue}.dlx`)).toBe(false)
  })
})
