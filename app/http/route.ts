import type { Workflow } from "../../core/workflow/index.ts"
import { runEphemeral, type RetryPolicies, type Handlers } from "../runtime/index.ts"
import type { StandardSchemaV1 } from "./standardSchema.ts"

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

/** What a route's input schema validates: the decoded request, before the workflow sees it. */
export type RouteInput = {
  readonly params: Readonly<Record<string, string | undefined>>
  readonly query: Readonly<Record<string, string | readonly string[]>>
  /** The parsed JSON body; `undefined` when the request has none. */
  readonly body: unknown
}

/** The HTTP answer a route produces; the body is sent as JSON. */
export type Reply = { readonly status: number; readonly body?: unknown }

/** What the runtime needs to run a route's workflow. */
export type RuntimeConfig = {
  readonly handlers: Handlers
  readonly policies?: RetryPolicies
}

export type RouteDefinition<I, O> = {
  readonly method: Method
  /** Path with `:name` parameters, for example `/orders/:id`. */
  readonly path: `/${string}`
  /** Validates `{ params, query, body }` and produces the workflow's input. */
  readonly input: StandardSchemaV1<Partial<RouteInput>, I>
  readonly workflow: Workflow<I, O>
  readonly respond: (output: O) => Reply
}

/** One entry of the binding table: an HTTP route bound to the ephemeral workflow that serves it. */
export type Route = {
  readonly method: Method
  readonly path: `/${string}`
  /** Validates the input, runs the workflow as `workflowId` and answers with its reply. */
  readonly handle: (input: RouteInput, workflowId: string, runtime: RuntimeConfig) => Promise<Reply>
}

export const route = <I, O>(definition: RouteDefinition<I, O>): Route => ({
  method: definition.method,
  path: definition.path,
  handle: async (input, workflowId, runtime) => {
    const validated = await definition.input["~standard"].validate(input)
    if (validated.issues !== undefined) {
      return { status: 400, body: { error: "InvalidInput", issues: validated.issues } }
    }
    const result = await runEphemeral(definition.workflow, validated.value, { ...runtime, workflowId })
    if (!result.ok) {
      console.error(`workflow ${definition.workflow.name} crashed`, {
        workflowId,
        error: result.error.message,
        history: result.history,
      })
      return { status: 500, body: { error: "Internal", workflowId } }
    }
    return definition.respond(result.output)
  },
})
