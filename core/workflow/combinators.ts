import { err, ok, type Result } from "../result.ts"
import { Now } from "./builtins.ts"
import { All, AwaitAny, Compensate, isCompensate, SleepUntil, type AwaitAnyTimeout } from "./framework.ts"
import type { Outcome, Request, Unavailable, ValueOf } from "./request.ts"
import { call } from "./workflow.ts"

/** A sub-workflow: a generator that yields requests and returns its result. */
export type Branch<A = unknown> = Generator<Request, A, unknown>

type ResultsOf<Branches extends readonly Branch[]> = {
  -readonly [Index in keyof Branches]: Branches[Index] extends Branch<infer A> ? A : never
}

type Slot = { readonly branch: Branch; readonly step: IteratorResult<Request, unknown> }

const advance = (slot: Slot, outcome: unknown): Slot => ({ branch: slot.branch, step: slot.branch.next(outcome) })

/** Forwards a branch's leading `Compensate` markers upward, in order, until it wants a real request or finishes. */
function* forwardMarkers(slot: Slot): Generator<Request, Slot, unknown> {
  if (slot.step.done === true || !isCompensate(slot.step.value)) return slot
  return yield* forwardMarkers(advance(slot, yield slot.step.value))
}

function* forwardAllMarkers(slots: readonly Slot[]): Generator<Request, readonly Slot[], unknown> {
  const [first, ...rest] = slots
  if (first === undefined) return []
  const forwarded = yield* forwardMarkers(first)
  return [forwarded, ...(yield* forwardAllMarkers(rest))]
}

const unavailable = (request: Request, detail: string): Unavailable => ({
  tag: "Unavailable",
  requestType: request.type,
  detail,
})

function* runRounds(slots: readonly Slot[]): Generator<Request, readonly unknown[], unknown> {
  const settled = yield* forwardAllMarkers(slots)
  const pending = settled.flatMap((slot) => (slot.step.done === true ? [] : [slot.step.value]))
  if (pending.length === 0) return settled.map((slot) => slot.step.value)

  const round = yield* call(All.make({ requests: pending }))
  const outcomeAt = (position: number, request: Request): unknown =>
    round.ok ? round.value[position] : err(unavailable(request, "the parallel step was unavailable"))
  const next = settled.map((slot, index) =>
    slot.step.done === true
      ? slot
      : advance(slot, outcomeAt(settled.slice(0, index).filter((other) => other.step.done !== true).length, slot.step.value)),
  )
  return yield* runRounds(next)
}

/**
 * Runs sub-workflows "in parallel" in lockstep rounds. Every round yields ONE `All` request holding the
 * pending request of each unfinished branch (branch order), then feeds each branch its own outcome.
 * A round is a single history step with index-aligned results, so completion order never matters on replay.
 * Returns the branches' results as a tuple.
 *
 * `Compensate` markers a branch yields (via `withCompensation`) are not part of a round: they are forwarded
 * upward as ordinary yields between rounds, in branch order, so an enclosing `saga` still registers them.
 */
export function* all<const Branches extends readonly Branch[]>(
  branches: Branches,
): Generator<Request, ResultsOf<Branches>, unknown> {
  const started = branches.map((branch): Slot => ({ branch, step: branch.next() }))
  return (yield* runRounds(started)) as ResultsOf<Branches>
}

/** Waits (durably) until the given instant. */
export function* sleepUntil(epochMillis: number): Generator<Request, Outcome<ReturnType<typeof SleepUntil.make>>, unknown> {
  return yield* call(SleepUntil.make({ epochMillis }))
}

/** Waits for `milliseconds` measured from the recorded `Now`. If `Now` is unavailable, so is the sleep. */
export function* sleep(milliseconds: number): Generator<Request, Outcome<ReturnType<typeof SleepUntil.make>>, unknown> {
  const now = yield* call(Now.make())
  if (!now.ok) return now
  return yield* sleepUntil(now.value.epochMillis + milliseconds)
}

export type AwaitOptions = { readonly deadlineEpochMillis?: number }

/** Waits for the first of `signals`; fails with `Timeout` if the deadline passes first. */
export function* awaitAny(
  signals: readonly string[],
  options?: AwaitOptions,
): Generator<Request, Outcome<ReturnType<typeof AwaitAny.make>>, unknown> {
  const deadline = options?.deadlineEpochMillis
  return yield* call(AwaitAny.make(deadline === undefined ? { signals } : { signals, deadlineEpochMillis: deadline }))
}

/** Waits for one named signal; the received signal is typed as that name. */
export function* awaitSignal<const Name extends string>(
  name: Name,
  options?: AwaitOptions,
): Generator<Request, Result<AwaitAnyTimeout | Unavailable, { readonly signal: Name; readonly payload: unknown }>, unknown> {
  const outcome = yield* awaitAny([name], options)
  return outcome.ok ? ok({ signal: name, payload: outcome.value.payload }) : outcome
}

/**
 * Performs `request`; when it succeeds, registers `undo(value)` with the enclosing `saga` so a later
 * failure can reverse it. Must run inside a `saga`: the marker is meaningless to any interpreter.
 */
export function* withCompensation<R extends Request>(
  request: R,
  undo: (value: ValueOf<R>) => Request,
): Generator<Request, Outcome<R>, unknown> {
  const outcome = yield* call(request)
  if (outcome.ok) yield Compensate.make({ undo: undo(outcome.value) })
  return outcome
}
