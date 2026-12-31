import { defineRequest } from "./request.pure.ts"
import { call, defineWorkflow } from "./workflow.pure.ts"

/** One step a workflow instance recorded; a parallel step lists the types of the requests it ran together. */
export type InspectedStep = {
  readonly path: string
  readonly type: string
  readonly items?: readonly string[]
}

/** What an operator can see of a workflow instance without reading its payloads. */
export type InspectedWorkflow = {
  readonly workflowId: string
  readonly name: string
  readonly status: "running" | "waiting" | "completed" | "failed"
  /** The signals a parked instance is waiting for. */
  readonly waitingForSignals?: readonly string[]
  readonly output?: unknown
  readonly error?: string
  readonly historyLength: number
  readonly steps: readonly InspectedStep[]
}

/** There is no workflow instance with the id that was asked for. */
export type WorkflowNotFound = { readonly tag: "WorkflowNotFound" }

/** Reads the status and the recorded steps of a durable workflow instance. */
export const InspectWorkflow = defineRequest<{ readonly workflowId: string }, WorkflowNotFound, InspectedWorkflow>()(
  "workflows/Inspect",
)

/** The ephemeral workflow around `InspectWorkflow`, for a route, a tool or a command to bind. */
export const inspectWorkflow = defineWorkflow({ name: "workflows.inspect" }, (input: { readonly workflowId: string }) =>
  call(InspectWorkflow.make({ workflowId: input.workflowId })),
)
