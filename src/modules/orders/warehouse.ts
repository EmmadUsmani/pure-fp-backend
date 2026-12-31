import { Schema } from "effect"
import type { StandardSchemaV1 } from "@pure-fp-backend/framework/http"
import { rabbitConsumerDefinition } from "@pure-fp-backend/framework/module"
import { OrderId, ShipmentId } from "../../shared/brand.pure.ts"
import { domainValue } from "../../shared/wire.ts"
import { markShipped } from "./shipping.pure.ts"

/** The warehouse's own exchange, routing key and event: what we agree to read, not something we define. */
export const warehouseExchange = "warehouse.events"
export const shipmentDispatchedKey = "shipment.dispatched"

const ShipmentDispatched = Schema.Struct({
  orderId: domainValue(Schema.String, OrderId),
  shipmentId: domainValue(Schema.String, ShipmentId),
  dispatchedAt: Schema.String,
})

export type ShipmentDispatched = typeof ShipmentDispatched.Type

/** Decodes a `ShipmentDispatched` message body, rejecting an empty or missing order or shipment id. */
export const shipmentDispatchedSchema: StandardSchemaV1<unknown, ShipmentDispatched> = Schema.toStandardSchemaV1(ShipmentDispatched)

export const markShippedInput = ({ orderId, shipmentId }: ShipmentDispatched) => ({ orderId, shipmentId })

/** How the application consumes the warehouse's shipment events: from its exchange, through a queue of our own. */
export const warehouseShipments = rabbitConsumerDefinition({
  exchange: warehouseExchange,
  routingKey: shipmentDispatchedKey,
  queue: "orders.shipments",
  schema: shipmentDispatchedSchema,
  workflow: markShipped,
  toInput: markShippedInput,
})
