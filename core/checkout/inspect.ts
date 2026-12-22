import { call, defineWorkflow } from "@pure-fp-backend/framework"
import { InspectWorkflow } from "./requests.ts"

/** The read behind `GET /workflows/:id`. */
export const inspectWorkflow = defineWorkflow({ name: "workflows.inspect" }, (input: { readonly workflowId: string }) =>
  call(InspectWorkflow.make({ workflowId: input.workflowId })),
)
