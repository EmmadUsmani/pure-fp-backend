/** A computation that either succeeded with `value` or failed with `error`. Pure code never throws. */
export type Result<E, A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: E }

export const ok = <A>(value: A): Result<never, A> => ({ ok: true, value })

export const err = <E>(error: E): Result<E, never> => ({ ok: false, error })

export const map = <E, A, B>(result: Result<E, A>, f: (a: A) => B): Result<E, B> =>
  result.ok ? ok(f(result.value)) : result

export const flatMap = <E1, A, E2, B>(
  result: Result<E1, A>,
  f: (a: A) => Result<E2, B>,
): Result<E1 | E2, B> => (result.ok ? f(result.value) : result)
