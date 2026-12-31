import { err, ok, type Result } from "../result.pure.ts"
import { awaitAny, type AwaitOptions } from "./combinators.pure.ts"
import { StartChild, type AwaitAnyTimeout } from "./framework.pure.ts"
import type { Request, Unavailable } from "./request.pure.ts"
import { call, type Workflow } from "./workflow.pure.ts"

declare const outputOf: unique symbol

/** Names a started child. Phantom-typed by the child's output `O`, so `awaitChild` knows what it will return. */
export type ChildHandle<O> = {
  readonly childId: string
  /** Phantom: never present at runtime. */
  readonly [outputOf]?: O
}

export type ChildFailed = { readonly tag: "ChildFailed"; readonly error: string }

/** What the runtime delivers on `childSignal(childId)` when the child ends. */
type Completion = { readonly ok: true; readonly output: unknown } | { readonly ok: false; readonly error: string }

/** The signal the runtime delivers to the parent when child `childId` finishes. */
export const childSignal = (childId: string): string => `workflow.completed:${childId}`

const isCompletion = (payload: unknown): payload is Completion =>
  typeof payload === "object" &&
  payload !== null &&
  "ok" in payload &&
  (payload.ok === true ? "output" in payload : payload.ok === false && "error" in payload && typeof payload.error === "string")

/**
 * Starts `workflow` as a child with `input`. The child's id is `${parentId}/${path}` (see `StartChild`), so a replayed
 * step addresses the same child. Does not wait for it: pass the handle to `awaitChild`.
 */
export function* startChild<I, O>(
  workflow: Workflow<I, O>,
  input: I,
): Generator<Request, Result<Unavailable, ChildHandle<O>>, unknown> {
  return yield* call(StartChild.make({ workflow: workflow.name, input }))
}

/**
 * Waits for the child to finish, optionally until a deadline. Returns the child's output, `ChildFailed` if it
 * failed, or `Timeout`. Not supported inside `all` branches (see `all`).
 */
export function* awaitChild<O>(
  handle: ChildHandle<O>,
  options?: AwaitOptions,
): Generator<Request, Result<ChildFailed | AwaitAnyTimeout | Unavailable, O>, unknown> {
  const received = yield* awaitAny([childSignal(handle.childId)], options)
  if (!received.ok) return received
  const completion = received.value.payload
  if (!isCompletion(completion)) return err({ tag: "ChildFailed", error: "malformed completion signal" })
  // The one trust point: the handle's phantom `O` is what the child's workflow declared it returns.
  return completion.ok ? ok(completion.output as O) : err({ tag: "ChildFailed", error: completion.error })
}
