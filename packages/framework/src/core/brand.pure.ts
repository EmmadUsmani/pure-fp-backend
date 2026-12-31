import { err, ok, type Result } from "./result.pure.ts"

declare const brand: unique symbol

/** A `T` that has passed validation for `B`. Only the constructors below produce one. */
export type Brand<T, B extends string> = T & { readonly [brand]: B }

export type InvalidValue = { readonly tag: "InvalidValue"; readonly kind: string; readonly value: unknown }

const invalid = (kind: string, value: unknown): Result<InvalidValue, never> =>
  err({ tag: "InvalidValue", kind, value })

/** A constructor for a branded string that accepts any non-empty one. */
export const nonEmptyId =
  <B extends string>(kind: B) =>
  (value: string): Result<InvalidValue, Brand<string, B>> =>
    value.length > 0 ? ok(value as Brand<string, B>) : invalid(kind, value)

/** A constructor for a branded number that accepts any non-negative safe integer. */
export const nonNegativeInt =
  <B extends string>(kind: B) =>
  (value: number): Result<InvalidValue, Brand<number, B>> =>
    Number.isSafeInteger(value) && value >= 0 ? ok(value as Brand<number, B>) : invalid(kind, value)

/** The key the runtime derives for one step and hands to every adapter; see `stepKey`. */
export type IdempotencyKey = Brand<string, "IdempotencyKey">
export const IdempotencyKey = nonEmptyId("IdempotencyKey")
