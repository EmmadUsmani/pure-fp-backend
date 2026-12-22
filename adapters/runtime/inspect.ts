import { InspectWorkflow, type InspectedStep } from "../../core/checkout/index.ts"
import { err, ok } from "../../core/result.ts"
import { All, type HistoryEntry } from "../../core/workflow/index.ts"
import { handler, type Handlers } from "../../app/runtime/handler.ts"
import type { WorkflowStore } from "../../app/runtime/workflowStore.ts"

const stepOf = ({ path, request }: HistoryEntry): InspectedStep =>
  request.type === All.type
    ? { path, type: request.type, items: (request.payload as ReturnType<typeof All.make>["payload"]).requests.map(({ type }) => type) }
    : { path, type: request.type }

/** Reads a workflow instance's status and the types of the steps recorded so far, never their payloads. */
export const inspectHandlers = (store: WorkflowStore): Handlers =>
  handler(InspectWorkflow, async ({ workflowId }) => {
    const loaded = await store.load(workflowId)
    if (loaded === undefined) return err({ tag: "WorkflowNotFound" })
    const { instance, history } = loaded
    return ok({
      workflowId,
      name: instance.name,
      status: instance.status,
      ...(instance.waiting?.kind === "signal" ? { waitingForSignals: instance.waiting.signals } : {}),
      ...(instance.output === undefined ? {} : { output: instance.output }),
      ...(instance.error === undefined ? {} : { error: instance.error }),
      historyLength: history.length,
      steps: history.map(stepOf),
    })
  })
