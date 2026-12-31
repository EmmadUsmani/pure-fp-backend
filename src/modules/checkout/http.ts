import { ok } from "@pure-fp-backend/framework"
import { Schema } from "effect"
import { route } from "@pure-fp-backend/framework/http"
import { cancelOrder, paymentAuthorized, placeOrder } from "./workflows.pure.ts"
import { CancelReasonSchema, OrderLineSchema } from "../orders/index.ts"
import { respondWith } from "../../shared/respond.ts"
import { OrderIdSchema, routeInput } from "../../shared/wire.ts"

export const checkoutRoutes = [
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
  route({
    method: "POST",
    path: "/payments/webhook",
    input: routeInput(
      Schema.Struct({ body: Schema.Struct({ orderId: OrderIdSchema, authorizationId: Schema.NonEmptyString }) }),
      ({ body }) => ({ orderId: body.orderId, authorizationId: body.authorizationId }),
    ),
    workflow: paymentAuthorized,
    respond: (result) => respondWith(202)(result.ok ? ok({ accepted: true }) : result),
  }),
]
