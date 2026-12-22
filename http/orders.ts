import { Schema } from "effect"
import { route } from "@pure-fp-backend/framework/http"
import { cancelOrder, getOrder, placeOrder } from "../core/orders/index.ts"
import { respondWith } from "./respond.ts"
import { CancelReasonSchema, OrderIdSchema, OrderLineSchema, routeInput } from "./schemas.ts"

export const orderRoutes = [
  route({
    method: "POST",
    path: "/orders",
    input: routeInput(
      Schema.Struct({ body: Schema.Struct({ lines: Schema.Array(OrderLineSchema) }) }),
      ({ body }) => ({ lines: body.lines }),
    ),
    workflow: placeOrder,
    respond: respondWith(201),
  }),
  route({
    method: "GET",
    path: "/orders/:id",
    input: routeInput(Schema.Struct({ params: Schema.Struct({ id: OrderIdSchema }) }), ({ params }) => ({
      orderId: params.id,
    })),
    workflow: getOrder,
    respond: respondWith(200),
  }),
  route({
    method: "POST",
    path: "/orders/:id/cancel",
    input: routeInput(
      Schema.Struct({
        params: Schema.Struct({ id: OrderIdSchema }),
        body: Schema.Struct({ reason: CancelReasonSchema }),
      }),
      ({ params, body }) => ({ orderId: params.id, reason: body.reason }),
    ),
    workflow: cancelOrder,
    respond: respondWith(200),
  }),
]
