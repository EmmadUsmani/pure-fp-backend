import { Effect, type Tracer } from "effect"
import { err, ok, type History, type Request, type Result, type Workflow } from "../core/index.pure.ts"
import { builtinHandlers } from "./builtins.ts"
import { combineHandlers, type Handlers } from "./handler.ts"
import { interpret } from "./interpret.ts"
import type { RetryPolicies } from "./policy.ts"

export type RuntimeOptions = {
  readonly handlers: Handlers
  /** Pass a client idempotency key so a retried call reuses the same step keys. Defaults to a fresh UUID. */
  readonly workflowId?: string
  readonly policies?: RetryPolicies
}

/** The flight recorder: `history` is returned on success and on a crash, so a failure can be replayed. */
export type RunResult<O> =
  | { readonly ok: true; readonly output: O; readonly history: History }
  | {
      readonly ok: false
      readonly error: { readonly tag: "WorkflowCrashed"; readonly message: string }
      readonly history: History
    }

const advance = <O>(resume: () => IteratorResult<Request, O>): Result<string, IteratorResult<Request, O>> => {
  try {
    return ok(resume())
  } catch (thrown) {
    return err(thrown instanceof Error ? thrown.message : String(thrown))
  }
}

const runBody = <I, O>(
  workflow: Workflow<I, O>,
  input: I,
  workflowId: string,
  handlers: Handlers,
  options: RuntimeOptions,
): Effect.Effect<RunResult<O>> => {
  const generator = workflow.body(input)
  const step = (next: Result<string, IteratorResult<Request, O>>, history: History): Effect.Effect<RunResult<O>> => {
    if (!next.ok) {
      return Effect.succeed({ ok: false, error: { tag: "WorkflowCrashed", message: next.error }, history })
    }
    if (next.value.done === true) return Effect.succeed({ ok: true, output: next.value.value, history })
    const request = next.value.value
    const path = String(history.length)
    return interpret(handlers, options.policies, { workflowId, path }, request).pipe(
      Effect.flatMap((result) =>
        step(
          advance(() => generator.next(result)),
          [...history, { path, request, result }],
        ),
      ),
    )
  }
  return step(
    advance(() => generator.next()),
    [],
  )
}

const ephemeralEffect = <I, O>(workflow: Workflow<I, O>, input: I, options: RuntimeOptions) => {
  const workflowId = options.workflowId ?? crypto.randomUUID()
  const handlers = combineHandlers(builtinHandlers, options.handlers)
  return runBody(workflow, input, workflowId, handlers, options).pipe(
    Effect.withSpan(`workflow ${workflow.name}`, {
      attributes: {
        "workflow.id": workflowId,
        "workflow.name": workflow.name,
        "workflow.version": workflow.version,
      },
    }),
  )
}

/**
 * Runs a workflow in memory from start to finish, answering each request with its handler.
 * Nothing is stored: the generator stays alive for the whole run. Never rejects; a throwing
 * workflow body resolves to `WorkflowCrashed` with the history recorded so far.
 */
export const runEphemeral = <I, O>(workflow: Workflow<I, O>, input: I, options: RuntimeOptions): Promise<RunResult<O>> =>
  Effect.runPromise(ephemeralEffect(workflow, input, options))

/**
 * `runEphemeral` with a caller-supplied Effect tracer, so tests can capture spans.
 * @internal Stripped from the published declarations, so `effect` stays out of the public types.
 */
export const runEphemeralTraced = <I, O>(
  workflow: Workflow<I, O>,
  input: I,
  options: RuntimeOptions,
  tracer: Tracer.Tracer,
): Promise<RunResult<O>> => Effect.runPromise(Effect.withTracer(ephemeralEffect(workflow, input, options), tracer))
