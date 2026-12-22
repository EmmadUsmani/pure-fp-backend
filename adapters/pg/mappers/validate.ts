import type { InvalidValue } from "../../../core/brand.ts"
import { err, ok, type Result } from "../../../core/result.ts"
import type { Check } from "./corruptRow.ts"

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const describeInvalid = (field: string, { kind, value }: InvalidValue) => `${field}: ${JSON.stringify(value)} is not a valid ${kind}`

const brandedBy = <A, Raw>(
  type: "string" | "number",
  construct: (raw: Raw) => Result<InvalidValue, A>,
  field: string,
  value: unknown,
): Check<A> => {
  if (typeof value !== type) return err(`${field}: expected a ${type}, got ${JSON.stringify(value)}`)
  const constructed = construct(value as Raw)
  return constructed.ok ? constructed : err(describeInvalid(field, constructed.error))
}

/** A stored string, run through the domain constructor for its branded type. */
export const brandedText = <A>(construct: (raw: string) => Result<InvalidValue, A>, field: string, value: unknown): Check<A> =>
  brandedBy("string", construct, field, value)

/** A stored number, run through the domain constructor for its branded type. */
export const brandedNumber = <A>(construct: (raw: number) => Result<InvalidValue, A>, field: string, value: unknown): Check<A> =>
  brandedBy("number", construct, field, value)

/** A stored string that must be one of the keys of `allowed`; a `Record` over the union keeps the key list exhaustive. */
export const oneOf = <K extends string>(allowed: Readonly<Record<K, unknown>>, field: string, value: unknown): Check<K> =>
  typeof value === "string" && Object.hasOwn(allowed, value)
    ? ok(value as K)
    : err(`${field}: ${JSON.stringify(value)} is not one of ${Object.keys(allowed).join(", ")}`)

/** The first failure, or every value in order. */
export const all = <A>(checks: readonly Check<A>[]): Check<readonly A[]> =>
  checks.reduce<Check<readonly A[]>>(
    (collected, check) => (collected.ok ? (check.ok ? ok([...collected.value, check.value]) : check) : collected),
    ok([]),
  )
