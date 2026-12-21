import { Schema } from "effect"
import { route, type Reply } from "../app/http/index.ts"
import { cancelOrder, getOrder, placeOrder, type Order } from "../core/orders/index.ts"
import type { Result } from "../core/result.ts"
import { CancelReasonSchema, OrderIdSchema, OrderLineSchema, routeInput } from "./schemas.ts"

const statusByErrorTag: Readonly<Record<string, number>> = {
  OrderNotFound: 404,
  InvalidTransition: 409,
  TooMuchContention: 409,
  Unavailable: 503,
}

/** Any other error is a domain rule saying no: the request was understood but cannot be done. */
const unprocessable = 422

const respondWith =
  (successStatus: number) =>
  (result: Result<{ readonly tag: string }, Order>): Reply =>
    result.ok
      ? { status: successStatus, body: result.value }
      : { status: statusByErrorTag[result.error.tag] ?? unprocessable, body: { error: result.error.tag } }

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
