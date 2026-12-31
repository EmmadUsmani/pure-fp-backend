import { ContinueAsNew, Patched } from "./framework.pure.ts"
import type { Request } from "./request.pure.ts"

/**
 * Ends this run and starts a fresh run of the same workflow id with an empty history and `input`. Use it to
 * keep the history of a long-lived workflow bounded. Nothing after it executes: write `return yield* continueAsNew(next)`.
 *
 * The request has no value (`never`), so the runtime never answers it. If a driver resumes the generator anyway
 * (a runtime bug, or an interpreter that answers every request), it asks again instead of continuing: the
 * misuse shows up as a repeated `ContinueAsNew`, and `replay` reports a history that goes on past it as
 * `nonDeterminism`. Nothing after the call can ever run, and no `throw` or cast is needed.
 */
export function* continueAsNew<I>(input: I): Generator<Request, never, unknown> {
  yield ContinueAsNew.make({ input })
  return yield* continueAsNew(input)
}

/**
 * A version marker for changing a workflow while instances recorded by the old code are still in flight:
 *
 * ```ts
 * if (yield* patched("fraud-check")) {
 *   // new code
 * } else {
 *   // old code
 * }
 * ```
 *
 * `replay` answers it: `true` for a new execution (the runtime records a `Patched` entry) and when the history
 * recorded that entry; `false`, consuming nothing, when the history predates the patch at that step. So old
 * instances keep taking the old branch and new ones the new branch, with no `nonDeterminism`.
 *
 * Unlike other requests, `Patched` is answered with a bare boolean, not an `Outcome`.
 *
 * Limits: an old instance paused exactly at the patch point (its next request was dispatched but not yet
 * recorded) cannot be told from a new execution and takes the new branch, so patch only where that is safe.
 * Use each id on one code path, and not inside `all` branches (`Patched` must be a step of its own).
 *
 * Removing a patch, in two deploys. First wait until every instance recorded before the patch has finished
 * (nothing can need the `else` branch), then delete the `else` branch but keep the `patched` call. Then wait
 * until every instance that recorded the `Patched` entry has finished too, and delete the call. Removing the
 * call earlier makes `replay` report `nonDeterminism` for any history that still holds the entry.
 */
export function* patched(id: string): Generator<Request, boolean, unknown> {
  const answer = yield Patched.make({ id })
  return answer === true
}
