import type { Result } from "../result.pure.ts"

declare const resolvesTo: unique symbol

/**
 * A plain, serialisable description of one operation a workflow wants performed.
 * The interpreter carries it out; a test, a recorded history or a model checker can answer it instead.
 */
export type Request<Type extends string = string, Payload = unknown, E = unknown, A = unknown> = {
  readonly type: Type
  readonly payload: Payload
  /** Phantom: the domain error and value this request resolves to. Never present at runtime. */
  readonly [resolvesTo]?: { readonly error: E; readonly value: A }
}

export type ErrorOf<R> = R extends Request<string, unknown, infer E, unknown> ? E : never
export type ValueOf<R> = R extends Request<string, unknown, unknown, infer A> ? A : never
export type PayloadOf<R> = R extends Request<string, infer P> ? P : never

/**
 * No answer could be obtained (retries exhausted, timed out, the adapter crashed).
 * The effect may or may not have happened, which is why every request is idempotent.
 */
export type Unavailable = { readonly tag: "Unavailable"; readonly requestType: string; readonly detail: string }

/** What a workflow receives back for a request: the domain result, or `Unavailable`. */
export type Outcome<R> = Result<ErrorOf<R> | Unavailable, ValueOf<R>>

export type RequestDefinition<Type extends string, Payload, E, A> = {
  readonly type: Type
  readonly make: (payload: Payload) => Request<Type, Payload, E, A>
}

/**
 * Declares a request type: its payload, the domain error it can fail with and the value it returns.
 * `defineRequest<Payload, E, A>()("Type")` — the extra call lets `Type` be inferred as a literal.
 */
export const defineRequest =
  <Payload, E = never, A = void>() =>
  <const Type extends string>(type: Type): RequestDefinition<Type, Payload, E, A> => ({
    type,
    make: (payload) => ({ type, payload }),
  })
