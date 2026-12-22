import { Effect } from "effect"
import { err, ok, type Result } from "../../core/result.ts"
import {
  AwaitAny,
  childSignal,
  ContinueAsNew,
  feedLive,
  Now,
  Patched,
  replayLive,
  SleepUntil,
  StartChild,
  type Replayed,
  type Request,
  type Unavailable,
  type Workflow,
} from "../../core/workflow/index.ts"
import { builtinHandlers } from "./builtins.ts"
import { combineHandlers, handler, type Handlers } from "./handler.ts"
import { interpretDurable } from "./interpret.ts"
import type { RetryPolicies } from "./policy.ts"
import { workflowRegistry } from "./registry.ts"
import type { StatusPatch, WorkflowInstance, WorkflowStore } from "./workflowStore.ts"

export type AdvanceOptions = {
  readonly workflows: readonly Workflow[]
  readonly store: WorkflowStore
  readonly handlers: Handlers
  readonly policies?: RetryPolicies | undefined
  /** Replay the history before every step instead of feeding the generator the answer (see `replayEveryStepByDefault`). */
  readonly replayEveryStep: boolean
  /**
   * What to do with an instance whose workflow name or version this process does not have: `leave` it untouched for
   * another process that still runs that code, or `fail` it because no other process will.
   */
  readonly onUnregistered: "leave" | "fail"
  readonly log: (message: string) => void
}

/** The moment an advance runs at, and whether it may still write: a worker whose lease was taken over must stop. */
export type AdvanceContext = {
  readonly now: () => number
  readonly holdsLease: () => boolean
}

/** What happened to the instance an advance was asked about. */
export type Advanced = "missing" | "closed" | "unregistered" | "advanced" | "crashed"

/** The sticky default: set `PFB_REPLAY_EVERY_STEP=1` to replay before every step, e.g. to run a suite in both modes. */
export const replayEveryStepByDefault = (): boolean => process.env.PFB_REPLAY_EVERY_STEP === "1"

type Resting = Extract<Replayed<unknown>, { readonly tag: "next" | "done" }>

/** An instance as the advance knows it: the generator is suspended at `position`, `length` entries into the run. */
type Cursor = {
  readonly instance: WorkflowInstance
  readonly workflow: Workflow
  readonly length: number
  readonly generator: Generator<Request, unknown, unknown>
  readonly position: Resting
}

type Opened =
  | { readonly tag: "ready"; readonly cursor: Cursor }
  | { readonly tag: "missing" }
  | { readonly tag: "closed" }
  | { readonly tag: "unregistered" }
  /** The instance was failed on the spot: its code is gone or no longer matches its history. */
  | { readonly tag: "ended" }

type Move =
  | { readonly tag: "answered"; readonly result: unknown }
  /** The run ended without an answer (parked, concluded, lost a race): nothing more to do. */
  | { readonly tag: "stop" }
  /** A new run began: start again from the store. */
  | { readonly tag: "restart" }

type Ending = { readonly tag: "done"; readonly output: unknown } | { readonly tag: "failed"; readonly error: string }

type Step = (cursor: Cursor, request: Request, context: Run) => Effect.Effect<Move, string>

/** `AdvanceContext` plus the handlers for this advance, whose `Now` reads the same clock. */
type Run = AdvanceContext & { readonly handlers: Handlers }

const stopped: Move = { tag: "stop" }

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown))

/** A rejecting store is a crash: the advance stops and the instance is left for the next claim. */
const call = <A>(run: () => Promise<A>): Effect.Effect<A, string> => Effect.tryPromise({ try: run, catch: messageOf })

const failure = (replayed: Exclude<Replayed<unknown>, Resting>): string =>
  replayed.tag === "nonDeterminism"
    ? `non-determinism at step ${replayed.path}: history recorded ${replayed.recorded.type}, workflow yielded ${replayed.yielded.type}`
    : `history is longer than the workflow at step ${replayed.path}`

/** A throwing workflow body is a bug in the workflow, reported like any other failure to replay. */
const attempt = <A>(run: () => A): Result<string, A> => {
  try {
    return ok(run())
  } catch (thrown) {
    return err(`workflow threw: ${messageOf(thrown)}`)
  }
}

/** Keys and child ids are scoped to the run, so a step of a later run never reuses the key or child of the same path in an earlier one. */
const scopeOf = ({ id, runNumber }: WorkflowInstance): string => (runNumber === 1 ? id : `${id}/r${runNumber}`)

const unavailable = (request: Request, detail: string): Result<Unavailable, never> =>
  err({ tag: "Unavailable", requestType: request.type, detail })

/**
 * The one engine that moves a durable instance forward, shared by the in-process runtime and the worker:
 * rebuild where the instance is from its history, then answer the next request, record the answer and repeat,
 * until the instance finishes, parks (waiting for a signal or a time), fails, or loses a race. It never records
 * a step twice (appends are compare-and-set on the history length) and never gives up an instance to a crash:
 * a rejecting store ends the advance and leaves the instance as it was.
 *
 * Sticky mode feeds each recorded answer to the live generator; replay mode rebuilds it from the store before every
 * step. Both record the same history.
 */
export const createAdvance = (options: AdvanceOptions) => {
  const { store, policies, log } = options
  const registry = workflowRegistry(options.workflows)

  const setStatus = (id: string, patch: StatusPatch) => call(() => store.setStatus(id, patch))

  /** Ends the instance. The parent hears first: a crash in between replays the end and tells it again rather than not at all. */
  const conclude = (instance: WorkflowInstance, ending: Ending, context: Run): Effect.Effect<void, string> =>
    Effect.gen(function* () {
      if (!context.holdsLease()) return
      const { parentId } = instance
      if (parentId !== undefined) {
        const completion = ending.tag === "done" ? { ok: true, output: ending.output } : { ok: false, error: ending.error }
        yield* call(() => store.deliverSignal(parentId, childSignal(instance.id), completion))
      }
      yield* setStatus(
        instance.id,
        ending.tag === "done" ? { status: "completed", output: ending.output } : { status: "failed", error: ending.error },
      )
    })

  const open = (id: string, context: Run): Effect.Effect<Opened, string> =>
    Effect.gen(function* () {
      const loaded = yield* call(() => store.load(id))
      if (loaded === undefined) return { tag: "missing" }
      const { instance, history } = loaded
      if (instance.status === "completed" || instance.status === "failed") return { tag: "closed" }

      const workflow = registry.find(instance.name, instance.version)
      if (workflow === undefined) {
        if (options.onUnregistered === "leave") {
          log(`leaving ${id}: no ${instance.name} version ${instance.version} registered here`)
          return { tag: "unregistered" }
        }
        const detail = registry.knows(instance.name) ? `${instance.name} version ${instance.version}` : instance.name
        yield* conclude(instance, { tag: "failed", error: `unknown workflow ${detail}` }, context)
        return { tag: "ended" }
      }

      const live = attempt(() => replayLive(workflow, instance.input as never, history))
      if (!live.ok) {
        yield* conclude(instance, { tag: "failed", error: live.error }, context)
        return { tag: "ended" }
      }
      const { replayed, generator } = live.value
      if (replayed.tag !== "next" && replayed.tag !== "done") {
        yield* conclude(instance, { tag: "failed", error: failure(replayed) }, context)
        return { tag: "ended" }
      }
      // A parked instance that is moving again must not look parked: a crash now would leave it unclaimable.
      if (instance.status === "waiting") yield* setStatus(id, { status: "running" })
      return { tag: "ready", cursor: { instance, workflow, length: history.length, generator, position: replayed } }
    })

  /** What a stored result reads back as: the JSON round-trip (`undefined` fields dropped, `-0` → 0). */
  const asStored = (result: unknown): unknown => (result === undefined ? undefined : JSON.parse(JSON.stringify(result)))

  /** Feeds the generator `result` instead of replaying; undefined when the body threw (the instance is failed). */
  const feed = (cursor: Cursor, result: unknown, context: Run): Effect.Effect<Cursor | undefined, string> =>
    Effect.gen(function* () {
      const length = cursor.length + 1
      // Feed the result as a replay would see it after storage, so sticky and replay runs never diverge.
      const resumed = attempt(() => feedLive(cursor.generator, asStored(result), String(length)))
      if (resumed.ok) return { ...cursor, length, position: resumed.value }
      yield* conclude(cursor.instance, { tag: "failed", error: resumed.error }, context)
      return undefined
    })

  const record = (cursor: Cursor, request: Request, result: unknown): Effect.Effect<Move, string> =>
    call(() => store.append(cursor.instance.id, { path: String(cursor.length), request, result }, cursor.length)).pipe(
      Effect.map((appended): Move => (appended.ok ? { tag: "answered", result } : stopped)),
    )

  const park = (cursor: Cursor, patch: StatusPatch, context: Run): Effect.Effect<Move, string> =>
    context.holdsLease() ? setStatus(cursor.instance.id, patch).pipe(Effect.as(stopped)) : Effect.succeed(stopped)

  const awaitSignals: Step = (cursor, request, context) =>
    Effect.gen(function* () {
      const { signals, deadlineEpochMillis } = (request as ReturnType<typeof AwaitAny.make>).payload
      const taken = yield* call(() =>
        store.appendSignal(cursor.instance.id, request, String(cursor.length), signals, cursor.length),
      )
      if (taken.ok) return { tag: "answered", result: ok(taken.value) }
      if (taken.error.tag === "HistoryConflict") return stopped
      if (deadlineEpochMillis !== undefined && deadlineEpochMillis <= context.now()) {
        return yield* record(cursor, request, err({ tag: "Timeout" }))
      }
      return yield* park(
        cursor,
        {
          status: "waiting",
          waiting:
            deadlineEpochMillis === undefined
              ? { kind: "signal", signals }
              : { kind: "signal", signals, deadlineEpochMillis },
        },
        context,
      )
    })

  const sleepUntilWake: Step = (cursor, request, context) => {
    const { epochMillis } = (request as ReturnType<typeof SleepUntil.make>).payload
    return epochMillis <= context.now()
      ? record(cursor, request, ok(undefined))
      : park(cursor, { status: "waiting", waiting: { kind: "timer", wakeAtEpochMillis: epochMillis } }, context)
  }

  const startChild: Step = (cursor, request) =>
    Effect.gen(function* () {
      const { workflow: name, input } = (request as ReturnType<typeof StartChild.make>).payload
      const child = registry.latest(name)
      if (child === undefined) return yield* record(cursor, request, unavailable(request, `unknown workflow ${name}`))
      const childId = `${scopeOf(cursor.instance)}/${cursor.length}`
      yield* call(() =>
        store.create({ id: childId, name, version: child.version, input, parentId: cursor.instance.id }),
      )
      return yield* record(cursor, request, ok({ childId }))
    })

  const continueRunAsNew: Step = (cursor, request) =>
    Effect.gen(function* () {
      const { input } = (request as ReturnType<typeof ContinueAsNew.make>).payload
      const next = registry.latest(cursor.instance.name) ?? cursor.workflow
      yield* call(() => store.continueAsNew(cursor.instance.id, { input, version: next.version }))
      return { tag: "restart" }
    })

  const answerPatched: Step = (cursor, request) => record(cursor, request, true)

  const performStep: Step = (cursor, request, context) =>
    interpretDurable(
      context.handlers,
      policies,
      { workflowId: scopeOf(cursor.instance), path: String(cursor.length) },
      request,
    ).pipe(Effect.flatMap((outcome) => record(cursor, request, outcome)))

  const steps: Readonly<Record<string, Step>> = {
    [AwaitAny.type]: awaitSignals,
    [SleepUntil.type]: sleepUntilWake,
    [StartChild.type]: startChild,
    [ContinueAsNew.type]: continueRunAsNew,
    [Patched.type]: answerPatched,
  }

  /** The cursor to carry on from after `result` was recorded, or undefined when the instance ended. */
  const proceed = (cursor: Cursor, result: unknown, context: Run): Effect.Effect<Cursor | undefined, string> =>
    options.replayEveryStep
      ? open(cursor.instance.id, context).pipe(Effect.map((opened) => (opened.tag === "ready" ? opened.cursor : undefined)))
      : feed(cursor, result, context)

  const run = (first: Cursor, context: Run): Effect.Effect<void, string> =>
    Effect.gen(function* () {
      const fresh = { cursor: first as Cursor | undefined }
      while (fresh.cursor !== undefined) {
        const cursor: Cursor = fresh.cursor
        const { position } = cursor
        if (position.tag === "done") {
          yield* conclude(cursor.instance, { tag: "done", output: position.output }, context)
          return
        }
        if (!context.holdsLease()) {
          log(`stopping ${cursor.instance.id}: its lease was lost`)
          return
        }
        const move = yield* (steps[position.request.type] ?? performStep)(cursor, position.request, context)
        if (move.tag === "stop") return
        if (move.tag === "restart") {
          const opened = yield* open(cursor.instance.id, context)
          fresh.cursor = opened.tag === "ready" ? opened.cursor : undefined
        } else {
          fresh.cursor = yield* proceed(cursor, move.result, context)
        }
      }
    })

  return (id: string, context: AdvanceContext): Effect.Effect<Advanced> => {
    const full: Run = {
      ...context,
      handlers: combineHandlers(
        builtinHandlers,
        handler(Now, async () => ok({ epochMillis: context.now() })),
        options.handlers,
      ),
    }
    return Effect.gen(function* () {
      const opened = yield* open(id, full)
      if (opened.tag === "missing" || opened.tag === "closed" || opened.tag === "unregistered") return opened.tag
      if (opened.tag === "ended") return "advanced"
      const { instance } = opened.cursor
      yield* run(opened.cursor, full).pipe(
        Effect.withSpan(`workflow ${instance.name}`, {
          attributes: { "workflow.id": id, "workflow.name": instance.name, "workflow.version": instance.version },
        }),
      )
      return "advanced"
    }).pipe(
      Effect.catch((message) =>
        Effect.sync((): Advanced => {
          log(`advancing ${id} stopped: ${message}`)
          return "crashed"
        }),
      ),
    )
  }
}

export type Advance = ReturnType<typeof createAdvance>
