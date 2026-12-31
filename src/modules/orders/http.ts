import { Schema } from "effect"
import { route } from "@pure-fp-backend/framework/http"
import { getOrder } from "./workflows.pure.ts"
import { respondWith } from "../../shared/respond.ts"
import { OrderIdSchema, routeInput } from "../../shared/wire.ts"

export const orderRoutes = [
  route({
    method: "GET",
    path: "/orders/:id",
    input: routeInput(Schema.Struct({ params: Schema.Struct({ id: OrderIdSchema }) }), ({ params }) => ({
      orderId: params.id,
    })),
    workflow: getOrder,
    respond: respondWith(200),
  }),
]
