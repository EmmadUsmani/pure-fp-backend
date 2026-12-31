import { Schema } from "effect"
import { inspectWorkflow } from "@pure-fp-backend/framework"
import { tool } from "@pure-fp-backend/framework/mcp"
import { cancelOrder, getOrder, placeOrder } from "../core/orders/index.ts"
import { CancelReasonSchema, OrderIdSchema, OrderLineSchema } from "../http/schemas.ts"
import { respond } from "./respond.ts"
import { toolInput } from "./toolInput.ts"

/**
 * Written by hand: the schema derived from `OrderLineSchema` lists `"NaN"` and `"Infinity"` as
 * numbers, which only confuses a model. Validation still goes through `OrderLineSchema`.
 */
const placeOrderJsonSchema = {
  type: "object",
  properties: {
    lines: {
      type: "array",
      minItems: 1,
      description: "What the customer orders.",
      items: {
        type: "object",
        properties: {
          sku: { type: "string", minLength: 1, description: "The product's SKU." },
          quantity: { type: "integer", minimum: 1 },
          unitPriceCents: { type: "integer", minimum: 0, description: "Price of one unit, in cents." },
        },
        required: ["sku", "quantity", "unitPriceCents"],
        additionalProperties: false,
      },
    },
  },
  required: ["lines"],
  additionalProperties: false,
} as const

/** The example app's MCP tools: the same workflows its HTTP routes run. */
export const tools = [
  tool({
    name: "getOrder",
    description: "Reads an order: its lines, total and status.",
    input: toolInput(Schema.Struct({ orderId: OrderIdSchema }), ({ orderId }) => ({ orderId })),
    workflow: getOrder,
    respond,
    writes: false,
  }),
  tool({
    name: "placeOrder",
    description:
      "Places an order and starts its checkout. Pass an idempotencyKey so that retrying a call that timed out does not place a second order.",
    input: toolInput(Schema.Struct({ lines: Schema.Array(OrderLineSchema) }), ({ lines }) => ({ lines })),
    inputJsonSchema: placeOrderJsonSchema,
    workflow: placeOrder,
    respond,
    writes: true,
  }),
  tool({
    name: "cancelOrder",
    description: "Cancels an order that has not shipped and tells its checkout. Cancelling a cancelled order changes nothing.",
    input: toolInput(Schema.Struct({ orderId: OrderIdSchema, reason: CancelReasonSchema }), ({ orderId, reason }) => ({
      orderId,
      reason,
    })),
    workflow: cancelOrder,
    respond,
    writes: true,
  }),
  tool({
    name: "getWorkflowStatus",
    description: "Reads the status and recorded steps of a durable workflow, for example the checkout of an order (`checkout:<orderId>`).",
    input: toolInput(Schema.Struct({ workflowId: Schema.NonEmptyString }), ({ workflowId }) => ({ workflowId })),
    workflow: inspectWorkflow,
    respond,
    writes: false,
  }),
]
