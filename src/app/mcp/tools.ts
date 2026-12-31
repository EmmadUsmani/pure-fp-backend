import { Schema } from "effect"
import { inspectWorkflow } from "@pure-fp-backend/framework"
import { tool } from "@pure-fp-backend/framework/mcp"
import { checkoutTools } from "../../modules/checkout/index.ts"
import { orderTools } from "../../modules/orders/index.ts"
import { respond } from "../../shared/mcpRespond.ts"
import { toolInput } from "../../shared/toolInput.ts"

/** The example app's MCP tools: the same workflows its HTTP routes run. */
export const tools = [
  ...orderTools,
  ...checkoutTools,
  tool({
    name: "getWorkflowStatus",
    description: "Reads the status and recorded steps of a durable workflow, for example the checkout of an order (`checkout:<orderId>`).",
    input: toolInput(Schema.Struct({ workflowId: Schema.NonEmptyString }), ({ workflowId }) => ({ workflowId })),
    workflow: inspectWorkflow,
    respond,
    writes: false,
  }),
]
