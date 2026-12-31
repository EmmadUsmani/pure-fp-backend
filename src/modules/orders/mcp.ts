import { Schema } from "effect"
import { tool } from "@pure-fp-backend/framework/mcp"
import { respond } from "../../shared/mcpRespond.ts"
import { toolInput } from "../../shared/toolInput.ts"
import { OrderIdSchema } from "../../shared/wire.ts"
import { getOrder } from "./workflows.pure.ts"

export const orderTools = [
  tool({
    name: "getOrder",
    description: "Reads an order: its lines, total and status.",
    input: toolInput(Schema.Struct({ orderId: OrderIdSchema }), ({ orderId }) => ({ orderId })),
    workflow: getOrder,
    respond,
    writes: false,
  }),
]
