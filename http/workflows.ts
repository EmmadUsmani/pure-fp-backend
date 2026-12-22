import { Schema } from "effect"
import { route } from "@pure-fp-backend/framework/http"
import { inspectWorkflow } from "../core/checkout/index.ts"
import { respondWith } from "./respond.ts"
import { routeInput } from "./schemas.ts"

export const workflowRoutes = [
  route({
    method: "GET",
    path: "/workflows/:id",
    input: routeInput(Schema.Struct({ params: Schema.Struct({ id: Schema.NonEmptyString }) }), ({ params }) => ({
      workflowId: params.id,
    })),
    workflow: inspectWorkflow,
    respond: respondWith(200),
  }),
]
