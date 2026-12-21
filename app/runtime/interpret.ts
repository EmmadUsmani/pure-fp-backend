import { Cause, Effect, Schedule } from "effect"
import { stepKey, type Outcome, type Request, type Unavailable } from "../../core/workflow/index.ts"
import { err, type Result } from "../../core/result.ts"
import type { Handler, HandlerContext, Handlers } from "./handler.ts"
import { policyFor, type RetryPolicies, type RetryPolicy } from "./policy.ts"

/** Which step of which run a request belongs to; together they determine its idempotency key. */
export type StepContext = { readonly workflowId: string; readonly path: string }

type Settled = {
  readonly outcome: Outcome<Request>
  readonly attempts: number
  readonly label: "ok" | "error" | "unavailable"
}

const unavailable = (requestType: string, detail: string): Outcome<Request> =>
  err<Unavailable>({ tag: "Unavailable", requestType, detail })

const describeFailure = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

/** One try: the handler's resolved result, or a message for a rejection or timeout. */
const attempt = (
  run: Handler<unknown, unknown, unknown>,
  request: Request,
  context: Omit<HandlerContext, "signal">,
  timeoutMillis: number,
): Effect.Effect<Result<unknown, unknown>, string> =>
  Effect.tryPromise({
    // `signal` must be a declared parameter: Effect only supplies one when the thunk's arity is non-zero.
    try: (signal) => run(request.payload, { ...context, signal }),
    catch: describeFailure,
  }).pipe(
    Effect.timeout(timeoutMillis),
    Effect.mapError((failure) =>
      Cause.isTimeoutError(failure) ? `timed out after ${timeoutMillis} ms` : failure,
    ),
  )

const withRetries = (
  run: Handler<unknown, unknown, unknown>,
  request: Request,
  context: Omit<HandlerContext, "signal">,
  policy: RetryPolicy,
): Effect.Effect<Settled> =>
  Effect.suspend(() => {
    const counter = { attempts: 0 }
    return attempt(run, request, context, policy.timeoutMillis).pipe(
      Effect.tap(() => Effect.sync(() => void (counter.attempts += 1))),
      Effect.tapError(() => Effect.sync(() => void (counter.attempts += 1))),
      Effect.retry({
        schedule: Schedule.exponential(policy.baseDelayMillis),
        times: Math.max(policy.maxAttempts - 1, 0),
      }),
      Effect.match({
        onSuccess: (result): Settled => ({
          outcome: result,
          attempts: counter.attempts,
          label: result.ok ? "ok" : "error",
        }),
        onFailure: (detail): Settled => ({
          outcome: unavailable(request.type, detail),
          attempts: counter.attempts,
          label: "unavailable",
        }),
      }),
    )
  })

/**
 * Carries out one request against its handler: retries rejections and timeouts with exponential
 * backoff, passes domain results through untouched and reports exhaustion as `Unavailable`.
 * The returned effect never fails.
 */
export const interpret = (
  handlers: Handlers,
  policies: RetryPolicies | undefined,
  step: StepContext,
  request: Request,
): Effect.Effect<Outcome<Request>> => {
  const idempotencyKey = stepKey(step.workflowId, step.path)
  // `Handlers` is typed `Handler<never, …>` so any handler fits; the payload is unknown here by design.
  const run = handlers[request.type] as Handler<unknown, unknown, unknown> | undefined
  const settled: Effect.Effect<Settled> =
    run === undefined
      ? Effect.succeed({
          outcome: unavailable(request.type, `no handler for ${request.type}`),
          attempts: 0,
          label: "unavailable",
        })
      : withRetries(
          run,
          request,
          { workflowId: step.workflowId, path: step.path, idempotencyKey },
          policyFor(policies, request.type),
        )
  return Effect.gen(function* () {
    const { outcome, attempts, label } = yield* settled
    yield* Effect.annotateCurrentSpan({ "request.attempts": attempts, "request.outcome": label })
    return outcome
  }).pipe(
    Effect.withSpan(`request ${request.type}`, {
      attributes: {
        "workflow.id": step.workflowId,
        "workflow.step": step.path,
        "request.type": request.type,
        "request.idempotency_key": idempotencyKey,
      },
    }),
  )
}
