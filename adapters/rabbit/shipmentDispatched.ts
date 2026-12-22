import { Effect, Schema, SchemaGetter, SchemaIssue } from "effect"
import type { StandardSchemaV1 } from "../../app/http/index.ts"
import { ShipmentId } from "../../core/brand.ts"
import type { OrderId } from "../../core/brand.ts"
import { OrderIdSchema } from "../../http/schemas.ts"

/** The warehouse's own exchange, routing key and event: what we agree to read, not something we define. */
export const warehouseExchange = "warehouse.events"
export const shipmentDispatchedKey = "shipment.dispatched"

const ShipmentIdSchema = Schema.String.pipe(
  Schema.decodeTo(Schema.declare((value: unknown): value is ShipmentId => typeof value === "string" && ShipmentId(value).ok), {
    decode: SchemaGetter.transformEffect((value: string) => {
      const constructed = ShipmentId(value)
      return constructed.ok
        ? Effect.succeed(constructed.value)
        : Effect.fail(new SchemaIssue.InvalidValue({ message: "Invalid ShipmentId" }, value))
    }),
    encode: SchemaGetter.passthroughSubtype(),
  }),
)

const ShipmentDispatched = Schema.Struct({
  orderId: OrderIdSchema,
  shipmentId: ShipmentIdSchema,
  dispatchedAt: Schema.String,
})

export type ShipmentDispatched = {
  readonly orderId: OrderId
  readonly shipmentId: ShipmentId
  readonly dispatchedAt: string
}

/** Decodes a `ShipmentDispatched` message body, rejecting an empty or missing order or shipment id. */
export const shipmentDispatchedSchema: StandardSchemaV1<unknown, ShipmentDispatched> =
  Schema.toStandardSchemaV1(ShipmentDispatched)

export const markShippedInput = ({ orderId, shipmentId }: ShipmentDispatched) => ({ orderId, shipmentId })
