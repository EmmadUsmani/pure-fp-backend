import { markShippedInput, shipmentDispatchedKey, shipmentDispatchedSchema, warehouseExchange } from "../../adapters/rabbit/index.ts"

/** How the application consumes the warehouse's shipment events: from its exchange, through a queue of our own. */
export const warehouseShipments = {
  exchange: warehouseExchange,
  routingKey: shipmentDispatchedKey,
  queue: "orders.shipments",
  schema: shipmentDispatchedSchema,
  toInput: markShippedInput,
}
