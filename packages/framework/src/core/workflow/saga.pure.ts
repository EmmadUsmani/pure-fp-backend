import type { Result } from "../result.pure.ts"
import { INITIAL_BACKOFF_MILLIS, nextBackoff, sleep } from "./combinators.pure.ts"
import { isCompensate, type Undo } from "./framework.pure.ts"
import type { Request } from "./request.pure.ts"

/** Re-runs one undo until it succeeds, sleeping with exponential backoff (1 s doubling, capped at 60 s) between attempts. */
function* undoUntilSucceeds(undo: Undo, backoffMillis: number): Generator<Request, void, unknown> {
  const outcome = yield* undo()
  if (outcome.ok) return
  yield* sleep(backoffMillis)
  yield* undoUntilSucceeds(undo, nextBackoff(backoffMillis))
}

function* runUndos(undos: readonly Undo[]): Generator<Request, void, unknown> {
  const [latest, ...earlier] = undos
  if (latest === undefined) return
  yield* undoUntilSucceeds(latest, INITIAL_BACKOFF_MILLIS)
  yield* runUndos(earlier)
}

/** `undos` is a stack, most recently registered first, so running it in order is reverse registration order. */
function* run<E, A>(
  body: Generator<Request, Result<E, A>, unknown>,
  step: IteratorResult<Request, Result<E, A>>,
  undos: readonly Undo[],
): Generator<Request, Result<E, A>, unknown> {
  if (step.done === true) {
    if (!step.value.ok) yield* runUndos(undos)
    return step.value
  }
  if (isCompensate(step.value)) return yield* run(body, body.next(), [step.value.payload.undo, ...undos])
  return yield* run(body, body.next(yield step.value), undos)
}

/**
 * Runs a sub-workflow that returns a `Result`, undoing its `withCompensation` steps if it returns `err`.
 *
 * Every request the body yields is forwarded upward and its outcome fed back; `Compensate` markers are
 * intercepted and never reach the interpreter. On `err`, the registered undos run in reverse order, each
 * re-run until it returns `ok` (any `err` is retried after a `sleep` that doubles from 1 s up to 60 s),
 * and then the body's original `err` is returned. On `ok` the undos are discarded.
 *
 * An undo is a thunk returning a sub-workflow, not a stored request: the stack lives only in this generator,
 * and a replay rebuilds it because the body registers the same undos again. Undos must therefore be
 * deterministic and idempotent: a retry, or a replay, may run one more than once. Compensation retries
 * forever by design; the model checker relies on that as a fairness assumption (an undo eventually succeeds).
 */
export function* saga<E, A>(body: Generator<Request, Result<E, A>, unknown>): Generator<Request, Result<E, A>, unknown> {
  return yield* run(body, body.next(), [])
}
