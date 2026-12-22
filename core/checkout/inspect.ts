import { call, defineWorkflow } from "../workflow/index.ts"
import { InspectWorkflow } from "./requests.ts"

/** The read behind `GET /workflows/:id`. */
export const inspectWorkflow = defineWorkflow({ name: "workflows.inspect" }, (input: { readonly workflowId: string }) =>
  call(InspectWorkflow.make({ workflowId: input.workflowId })),
)
