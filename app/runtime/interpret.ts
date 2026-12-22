import { Cause, Clock, Effect, Schedule } from "effect"
import {
  All,
  AwaitAny,
  Compensate,
  ContinueAsNew,
  SleepUntil,
  StartChild,
  stepKey,
  type Outcome,
  type Request,
  type Unavailable,
} from "../../core/workflow/index.ts"
import { err, ok, type Result } from "../../core/result.ts"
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

type FrameworkRunners = Readonly<Record<string, FrameworkRequestRunner>>

type FrameworkRequestRunner = (
  handlers: Handlers,
  policies: RetryPolicies | undefined,
  step: StepContext,
  request: Request,
  runners: FrameworkRunners,
) => Effect.Effect<Outcome<Request>>

const settledFramework = (outcome: Outcome<Request>): Settled => ({
  outcome,
  attempts: 0,
  label: outcome.ok ? "ok" : "unavailable",
})

/** Runs every item concurrently; item `i` of the step at path `p` is its own step at `${p}.${i}`. */
const runAll: FrameworkRequestRunner = (handlers, policies, step, request, runners) => {
  const { requests } = (request as ReturnType<typeof All.make>).payload
  return Effect.forEach(
    requests,
    (item, index) =>
      interpretWith(runners, handlers, policies, { workflowId: step.workflowId, path: `${step.path}.${index}` }, item),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((outcomes) => ok(outcomes)))
}

/** Ephemeral sleep: waits in-process on Effect's clock. A durable runner parks the instance instead. */
const runSleepUntil: FrameworkRequestRunner = (_handlers, _policies, _step, request) => {
  const { epochMillis } = (request as ReturnType<typeof SleepUntil.make>).payload
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    yield* Effect.sleep(Math.max(epochMillis - now, 0))
    return ok(undefined)
  })
}

const refuse =
  (detail: string): FrameworkRequestRunner =>
  (_handlers, _policies, _step, request) =>
    Effect.succeed(unavailable(request.type, detail))

/** The framework's own requests, answered by the interpreter itself instead of an adapter's handler. */
const frameworkRunners: FrameworkRunners = {
  [All.type]: runAll,
  [SleepUntil.type]: runSleepUntil,
  [AwaitAny.type]: refuse("signals require a durable workflow"),
  [Compensate.type]: refuse("compensation registered outside a saga"),
}

const insideAll = (what: string): string => `${what} is not supported inside all: do it outside it`

/**
 * What a durable run answers for the requests that suspend it or change its run when they are an item of an `All`
 * round: nothing can suspend there, so each is `Unavailable`. As a step of their own the durable runner handles them.
 */
const durableFrameworkRunners: FrameworkRunners = {
  ...frameworkRunners,
  [SleepUntil.type]: refuse(insideAll("sleeping")),
  [AwaitAny.type]: refuse(insideAll("awaiting a signal")),
  [StartChild.type]: refuse(insideAll("starting a child")),
  [ContinueAsNew.type]: refuse(insideAll("continuing as new")),
}

const settleHandler = (
  handlers: Handlers,
  policies: RetryPolicies | undefined,
  step: StepContext,
  request: Request,
  idempotencyKey: ReturnType<typeof stepKey>,
): Effect.Effect<Settled> => {
  // `Handlers` is typed `Handler<never, …>` so any handler fits; the payload is unknown here by design.
  const run = handlers[request.type] as Handler<unknown, unknown, unknown> | undefined
  return run === undefined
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
}

/**
 * Carries out one request. Framework requests (`All`, `SleepUntil`, `AwaitAny`, `Compensate`) are
 * answered here; every other request goes to its handler: rejections and timeouts are retried with
 * exponential backoff, domain results pass through untouched and exhaustion is reported as `Unavailable`.
 * The returned effect never fails.
 */
export const interpret = (
  handlers: Handlers,
  policies: RetryPolicies | undefined,
  step: StepContext,
  request: Request,
): Effect.Effect<Outcome<Request>> => interpretWith(frameworkRunners, handlers, policies, step, request)

/** `interpret` for a durable runner's steps: waits, children and `ContinueAsNew` inside an `All` are `Unavailable`, not run. */
export const interpretDurable = (
  handlers: Handlers,
  policies: RetryPolicies | undefined,
  step: StepContext,
  request: Request,
): Effect.Effect<Outcome<Request>> => interpretWith(durableFrameworkRunners, handlers, policies, step, request)

const interpretWith = (
  runners: FrameworkRunners,
  handlers: Handlers,
  policies: RetryPolicies | undefined,
  step: StepContext,
  request: Request,
): Effect.Effect<Outcome<Request>> => {
  const idempotencyKey = stepKey(step.workflowId, step.path)
  const runFramework = runners[request.type]
  const settled: Effect.Effect<Settled> =
    runFramework === undefined
      ? settleHandler(handlers, policies, step, request, idempotencyKey)
      : runFramework(handlers, policies, step, request, runners).pipe(Effect.map(settledFramework))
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
