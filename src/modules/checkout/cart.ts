import { kafkaConsumerDefinition } from "@pure-fp-backend/framework/module"
import { Schema } from "effect"
import { OrderLineSchema } from "../orders/index.ts"
import { placeOrder } from "./workflows.pure.ts"

/**
 * What the cart service publishes to `cart.checked_out`. The topic is the cart service's, not ours: this is the
 * part of its contract this application reads (the cart id is carried for logs and ignored by the order).
 */
const CartCheckedOut = Schema.Struct({ cartId: Schema.String, lines: Schema.Array(OrderLineSchema) })

/** How the application consumes the cart service's checkout events: validated, then placed as an order. */
export const cartCheckedOut = kafkaConsumerDefinition({
  topic: "cart.checked_out",
  groupId: "orders",
  schema: Schema.toStandardSchemaV1(CartCheckedOut),
  workflow: placeOrder,
  toInput: ({ lines }) => ({ lines }),
})
