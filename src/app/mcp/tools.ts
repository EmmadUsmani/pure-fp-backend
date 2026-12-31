import { Schema } from "effect"
import { inspectWorkflow } from "@pure-fp-backend/framework"
import { tool, type Tool } from "@pure-fp-backend/framework/mcp"
import { modules } from "../modules.ts"
import { respond } from "../../shared/mcpRespond.ts"
import { toolInput } from "../../shared/toolInput.ts"

/** The application's own tools, beside the modules'. */
const workflowTools = [
  tool({
    name: "getWorkflowStatus",
    description: "Reads the status and recorded steps of a durable workflow, for example the checkout of an order (`checkout:<orderId>`).",
    input: toolInput(Schema.Struct({ workflowId: Schema.NonEmptyString }), ({ workflowId }) => ({ workflowId })),
    workflow: inspectWorkflow,
    respond,
    writes: false,
  }),
]

/** The modules' tools and the application's own, which shows a workflow's status. */
export const appTools = (moduleTools: readonly Tool[]) => [...moduleTools, ...workflowTools]

/** The example app's MCP tools: the same workflows its HTTP routes run. */
export const tools = appTools(modules.flatMap((module) => module.tools))
