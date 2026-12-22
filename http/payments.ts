import { ok } from "@pure-fp-backend/framework"
import { Schema } from "effect"
import { route } from "@pure-fp-backend/framework/http"
import { paymentAuthorized } from "../core/payments/index.ts"
import { respondWith } from "./respond.ts"
import { OrderIdSchema, routeInput } from "./schemas.ts"

export const paymentRoutes = [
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
