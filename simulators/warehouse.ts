/*
 * A stand-in for the legacy warehouse system. It owns the `warehouse.events` exchange and publishes
 * `ShipmentDispatched` events to it; it knows nothing about the services that consume them.
 *
 *   RABBITMQ_URL=amqp://pfb:pfb@localhost:55672 node simulators/warehouse.ts <orderId>...
 */
import { Connection } from "rabbitmq-client"

export const defaultExchange = "warehouse.events"
export const dispatchedRoutingKey = "shipment.dispatched"

export type DispatchOptions = {
  /** Defaults to `dispatch-<orderId>`, so dispatching the same order twice sends the same message twice. */
  readonly messageId?: string
}

export type Warehouse = {
  dispatch(orderId: string, options?: DispatchOptions): Promise<void>
  close(): Promise<void>
}

/** Connects, declares the exchange the warehouse owns, and returns the means to publish to it. */
export const openWarehouse = async ({ url, exchange = defaultExchange }: { readonly url: string; readonly exchange?: string }): Promise<Warehouse> => {
  const connection = new Connection(url)
  connection.on("error", (error: unknown) => console.error("[warehouse]", error))
  await connection.exchangeDeclare({ exchange, type: "topic", durable: true })
  const publisher = connection.createPublisher({ confirm: true })
  publisher.on("basic.return", ({ messageId }) =>
    console.warn(`[warehouse] no queue is bound for message ${messageId}; it was dropped`),
  )
  return {
    dispatch: (orderId, options = {}) =>
      publisher.send(
        { exchange, routingKey: dispatchedRoutingKey, messageId: options.messageId ?? `dispatch-${orderId}`, durable: true, mandatory: true },
        { orderId, shipmentId: `shipment-${orderId}`, dispatchedAt: new Date().toISOString() },
      ),
    close: async () => {
      await publisher.close()
      await connection.close()
    },
  }
}

if (import.meta.main) {
  const orderIds = process.argv.slice(2)
  if (orderIds.length === 0) {
    console.error("usage: node simulators/warehouse.ts <orderId>...")
    process.exit(2)
  }
  const warehouse = await openWarehouse({ url: process.env.RABBITMQ_URL ?? "amqp://pfb:pfb@localhost:55672" })
  try {
    for (const orderId of orderIds) {
      await warehouse.dispatch(orderId)
      console.log(`[warehouse] dispatched ${orderId}`)
    }
  } finally {
    await warehouse.close()
  }
}
