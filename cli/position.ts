import { err, ok, type Result } from "../core/result.ts"
import { replay, type History, type Replayed, type Workflow } from "../core/workflow/index.ts"
import { workflowRegistry } from "../app/runtime/registry.ts"
import type { WorkflowInstance } from "../app/runtime/index.ts"

/** Where a replay leaves a workflow; `replayFailed` is a body that threw (typically an input it cannot read), `unavailable` a workflow this process has no code for. */
export type Position =
  | Replayed<unknown>
  | { readonly tag: "replayFailed"; readonly message: string }
  | { readonly tag: "unavailable"; readonly reason: string }

/** The exact code version the instance was started with, or why this process does not have it. */
export const findWorkflow = (
  workflows: readonly Workflow<never, unknown>[],
  { name, version }: WorkflowInstance,
): Result<string, Workflow<never, unknown>> => {
  const registry = workflowRegistry(workflows)
  const found = registry.find(name, version)
  if (found !== undefined) return ok(found)
  return err(
    registry.knows(name)
      ? `workflow "${name}" is registered, but not at version ${version}`
      : `workflow "${name}" is not registered`,
  )
}

/** `replay` against `history`, with a throwing workflow body reported as a position instead of crashing the CLI. */
export const replayAt = (workflow: Workflow<never, unknown>, instance: WorkflowInstance, history: History): Position => {
  try {
    // The stored input was recorded by this workflow's own start, so it is the input type the code declared.
    return replay(workflow, instance.input as never, history)
  } catch (error) {
    return { tag: "replayFailed", message: error instanceof Error ? error.message : String(error) }
  }
}
