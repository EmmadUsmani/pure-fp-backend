import type { Result } from "../result.pure.ts"
import { defineRequest, type Request } from "./request.pure.ts"

/**
 * Several requests run concurrently as one step. Item `i` of step `p` is keyed with path `${p}.${i}`
 * (nested `All` items nest further) and `value` holds each item's outcome, aligned by index.
 */
export const All = defineRequest<{ readonly requests: readonly Request[] }, never, readonly unknown[]>()("framework/All")

/** Durably waits until the given instant. */
export const SleepUntil = defineRequest<{ readonly epochMillis: number }>()("framework/SleepUntil")

export type AwaitAnyTimeout = { readonly tag: "Timeout" }

/** Waits for the first of several named signals, or fails with `Timeout` once the deadline passes. */
export const AwaitAny = defineRequest<
  { readonly signals: readonly string[]; readonly deadlineEpochMillis?: number },
  AwaitAnyTimeout,
  { readonly signal: string; readonly payload: unknown }
>()("framework/AwaitAny")

/**
 * Starts another workflow as a child of this one. `workflow` is the child's name; the runtime creates the child
 * instance with the deterministic id `${parentId}/${path}`, where `path` is this step's history path, so a re-run of
 * the same step addresses the same child. Idempotent: starting an id that already exists returns that child's id.
 * When the child finishes, the runtime delivers the signal `workflow.completed:${childId}` to the parent.
 */
export const StartChild = defineRequest<
  { readonly workflow: string; readonly input: unknown },
  never,
  { readonly childId: string }
>()("framework/StartChild")

/**
 * Ends this run and starts a fresh run of the same workflow id with an empty history and `input`.
 * Nothing after it executes, so it has no value. Keeps the history of a long-lived workflow bounded.
 */
export const ContinueAsNew = defineRequest<{ readonly input: unknown }, never, never>()("framework/ContinueAsNew")

/**
 * A version marker for changing a workflow that has instances in flight. Unlike every other request, its answer is a
 * bare `boolean` (not an `Outcome`): the runtime answers `true` and records it; `replay` answers `false`, without
 * consuming a history entry, when the history predates the marker. See `patched`.
 */
export const Patched = defineRequest<{ readonly id: string }, never, boolean>()("framework/Patched")

/**
 * An undo: a sub-workflow that reverses an earlier step and returns `ok` once it has. `saga` re-runs it from
 * the start until it returns `ok`, so it must be deterministic and idempotent. It is a thunk because the
 * compensation stack is never persisted: on replay the body runs again and registers the same undos.
 */
export type Undo = () => Generator<Request, Result<unknown, unknown>, unknown>

/** Registers an undo with the enclosing `saga`. Only `saga` consumes it; no interpreter ever sees it from inside one. */
export const Compensate = defineRequest<{ readonly undo: Undo }>()("framework/Compensate")

export type CompensateRequest = ReturnType<typeof Compensate.make>

export const isCompensate = (request: Request): request is CompensateRequest => request.type === Compensate.type
