import { randomUUID } from "node:crypto"
import { Effect, type Tracer } from "effect"
import { err, ok, type Result } from "../../core/result.ts"
import {
  AwaitAny,
  Now,
  replay,
  SleepUntil,
  type History,
  type HistoryEntry,
  type Request,
  type Replayed,
  type Workflow,
} from "../../core/workflow/index.ts"
import { builtinHandlers } from "./builtins.ts"
import { combineHandlers, handler, type Handlers } from "./handler.ts"
import { interpret } from "./interpret.ts"
import type { RetryPolicies } from "./policy.ts"
import type { StatusPatch, WorkflowInstance, WorkflowStore } from "./workflowStore.ts"

export type DurableRuntimeOptions = {
  /** Every workflow an instance may be running, resolved by `instance.name`. */
  readonly workflows: readonly Workflow<never, unknown>[]
  readonly store: WorkflowStore
  readonly handlers: Handlers
  readonly policies?: RetryPolicies
  /** Epoch milliseconds, for `Now` and for deadlines and wake times. Defaults to the system clock. */
  readonly clock?: () => number
}

/**
 * Runs workflows durably: every step is recorded in the store, and the workflow is replayed from its
 * history before each one, so any process can pick an instance up where another left off. All methods
 * resolve to the instance as stored afterwards (`undefined` for an unknown id) and never record a step twice.
 */
export type DurableRuntime = {
  /** Creates the instance (idempotent by `workflowId`) and advances it as far as it can go. */
  start<I, O>(workflow: Workflow<I, O>, input: I, options: { readonly workflowId: string }): Promise<WorkflowInstance | undefined>
  /** Queues the signal, then advances the instance. */
  signal(id: string, name: string, payload: unknown): Promise<WorkflowInstance | undefined>
  /** Advances every instance that needs work at `nowEpochMillis` (running, due, or signalled) and is not leased; resolves to their ids. */
  tick(nowEpochMillis?: number): Promise<readonly string[]>
  /** Replays and runs steps until the instance finishes, parks, fails or loses a race with another advance. */
  advance(id: string): Promise<WorkflowInstance | undefined>
}

type Loaded = { readonly instance: WorkflowInstance; readonly history: History }
type Move = "continue" | "stop"

const leaseMillis = 30_000
const claimLimit = 1_000

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown))

/** A throwing workflow body is a bug in the workflow, reported like any other failure to replay. */
const tryReplay = (workflow: Workflow<never, unknown>, input: unknown, history: History): Result<string, Replayed<unknown>> => {
  try {
    // The instance stores the input it was started with, which is this workflow's input type.
    return ok(replay(workflow, input as never, history))
  } catch (thrown) {
    return err(messageOf(thrown))
  }
}

const failure = (replayed: Exclude<Replayed<unknown>, { tag: "next" | "done" }>): string =>
  replayed.tag === "nonDeterminism"
    ? `non-determinism at step ${replayed.path}: history recorded ${replayed.recorded.type}, workflow yielded ${replayed.yielded.type}`
    : `history is longer than the workflow at step ${replayed.path}`

const createRuntime = (options: DurableRuntimeOptions, tracer: Tracer.Tracer | undefined): DurableRuntime => {
  const { store, policies } = options
  const owner = randomUUID()
  const clock = options.clock ?? Date.now
  const registry = new Map(options.workflows.map((workflow) => [workflow.name, workflow]))
  const handlers = combineHandlers(
    builtinHandlers,
    handler(Now, async () => ok({ epochMillis: clock() })),
    options.handlers,
  )

  const setStatus = (id: string, patch: StatusPatch): Effect.Effect<Move> =>
    Effect.promise(() => store.setStatus(id, patch)).pipe(Effect.as("stop"))

  /** Records one step. A conflict (another advance won) or a rejection (a crash) both mean this advance stops. */
  const record = (id: string, entry: HistoryEntry, expectedLength: number): Effect.Effect<Move> =>
    Effect.tryPromise({ try: () => store.append(id, entry, expectedLength), catch: messageOf }).pipe(
      Effect.match({ onFailure: (): Move => "stop", onSuccess: (appended): Move => (appended.ok ? "continue" : "stop") }),
    )

  const entryFor = (history: History, request: Request, result: unknown): HistoryEntry => ({
    path: String(history.length),
    request,
    result,
  })

  const awaitSignals = (
    { instance, history }: Loaded,
    request: ReturnType<typeof AwaitAny.make>,
    nowEpochMillis: number,
  ): Effect.Effect<Move> =>
    Effect.gen(function* () {
      const { signals, deadlineEpochMillis } = request.payload
      const path = String(history.length)
      const appended = yield* Effect.tryPromise({
        try: () => store.appendSignal(instance.id, request, path, signals, history.length),
        catch: messageOf,
      }).pipe(Effect.match({ onFailure: () => undefined, onSuccess: (outcome) => outcome }))
      // A rejection is a crash, and a conflict means another advance won: either way this advance stops.
      if (appended === undefined) return "stop"
      if (appended.ok) return "continue"
      if (appended.error.tag === "HistoryConflict") return "stop"
      if (deadlineEpochMillis !== undefined && deadlineEpochMillis <= nowEpochMillis) {
        return yield* record(instance.id, entryFor(history, request, err({ tag: "Timeout" })), history.length)
      }
      return yield* setStatus(instance.id, {
        status: "waiting",
        waiting:
          deadlineEpochMillis === undefined
            ? { kind: "signal", signals }
            : { kind: "signal", signals, deadlineEpochMillis },
      })
    })

  const sleepUntilWake = (
    { instance, history }: Loaded,
    request: ReturnType<typeof SleepUntil.make>,
    nowEpochMillis: number,
  ): Effect.Effect<Move> => {
    const { epochMillis } = request.payload
    return epochMillis <= nowEpochMillis
      ? record(instance.id, entryFor(history, request, ok(undefined)), history.length)
      : setStatus(instance.id, { status: "waiting", waiting: { kind: "timer", wakeAtEpochMillis: epochMillis } })
  }

  const performStep = ({ instance, history }: Loaded, request: Request): Effect.Effect<Move> =>
    interpret(handlers, policies, { workflowId: instance.id, path: String(history.length) }, request).pipe(
      Effect.flatMap((outcome) => record(instance.id, entryFor(history, request, outcome), history.length)),
    )

  const stepOnce = (loaded: Loaded, nowEpochMillis: number): Effect.Effect<Move> => {
    const { instance, history } = loaded
    if (instance.status === "completed" || instance.status === "failed") return Effect.succeed("stop")
    const workflow = registry.get(instance.name)
    if (workflow === undefined) return setStatus(instance.id, { status: "failed", error: `unknown workflow ${instance.name}` })
    const replayed = tryReplay(workflow, instance.input, history)
    if (!replayed.ok) return setStatus(instance.id, { status: "failed", error: `workflow threw: ${replayed.error}` })
    const next = replayed.value
    if (next.tag === "done") return setStatus(instance.id, { status: "completed", output: next.output })
    if (next.tag !== "next") return setStatus(instance.id, { status: "failed", error: failure(next) })
    if (next.request.type === AwaitAny.type) {
      return awaitSignals(loaded, next.request as ReturnType<typeof AwaitAny.make>, nowEpochMillis)
    }
    if (next.request.type === SleepUntil.type) {
      return sleepUntilWake(loaded, next.request as ReturnType<typeof SleepUntil.make>, nowEpochMillis)
    }
    return performStep(loaded, next.request)
  }

  const reload = (id: string): Effect.Effect<Loaded | undefined> => Effect.promise(() => store.load(id))

  const run = (loaded: Loaded, nowOf: () => number): Effect.Effect<void> =>
    stepOnce(loaded, nowOf()).pipe(
      Effect.flatMap((move) => (move === "stop" ? Effect.void : reload(loaded.instance.id))),
      Effect.flatMap((next) => (next === undefined ? Effect.void : run(next, nowOf))),
    )

  const advanceEffect = (id: string, nowOf: () => number): Effect.Effect<WorkflowInstance | undefined> =>
    Effect.gen(function* () {
      const loaded = yield* reload(id)
      if (loaded === undefined) return undefined
      yield* run(loaded, nowOf).pipe(
        Effect.withSpan(`workflow ${loaded.instance.name}`, {
          attributes: {
            "workflow.id": id,
            "workflow.name": loaded.instance.name,
            "workflow.version": loaded.instance.version,
          },
        }),
      )
      return (yield* reload(id))?.instance
    })

  const execute = <A>(effect: Effect.Effect<A>): Promise<A> =>
    Effect.runPromise(tracer === undefined ? effect : Effect.withTracer(effect, tracer))

  const advanceAt = (id: string, nowOf: () => number) => execute(advanceEffect(id, nowOf))

  return {
    start: async (workflow, input, { workflowId }) => {
      await store.create({ id: workflowId, name: workflow.name, version: workflow.version, input })
      return advanceAt(workflowId, clock)
    },
    signal: async (id, name, payload) => {
      await store.deliverSignal(id, name, payload)
      return advanceAt(id, clock)
    },
    tick: async (nowEpochMillis) => {
      const nowOf = nowEpochMillis === undefined ? clock : () => nowEpochMillis
      const claimed = await store.claim(owner, nowOf(), leaseMillis, claimLimit)
      await Promise.all(
        claimed.map(async (id) => {
          await advanceAt(id, nowOf)
          await store.release(id, owner)
        }),
      )
      return claimed
    },
    advance: (id) => advanceAt(id, clock),
  }
}

/** See `DurableRuntime`. Effect runs the interpreter inside; none of it appears in this signature. */
export const createDurableRuntime = (options: DurableRuntimeOptions): DurableRuntime => createRuntime(options, undefined)

/** Internal: `createDurableRuntime` with a caller-supplied Effect tracer, so tests can capture spans. */
export const createDurableRuntimeTraced = (options: DurableRuntimeOptions, tracer: Tracer.Tracer): DurableRuntime =>
  createRuntime(options, tracer)
