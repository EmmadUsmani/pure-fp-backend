import { err, type Result } from "@pure-fp-backend/framework"

/** A stored row that does not describe a valid domain value: an infrastructure fault, not a domain outcome. */
export type CorruptRow = {
  readonly tag: "CorruptRow"
  readonly table: "orders" | "stock_items" | "stock_holds"
  readonly key: string
  readonly reason: string
}

/** The outcome of validating one stored value; the error is a reason, turned into a `CorruptRow` at the row boundary. */
export type Check<A> = Result<string, A>

/** Attaches the row's table and key to a failed check. */
export const asRowResult =
  (table: CorruptRow["table"], key: string) =>
  <A>(check: Check<A>): Result<CorruptRow, A> =>
    check.ok ? check : err({ tag: "CorruptRow", table, key, reason: check.error })

export const describeCorruptRow = ({ table, key, reason }: CorruptRow): string => `corrupt row ${table}/${key}: ${reason}`

/** For `Load`: a corrupt row makes the adapter reject (the runtime retries, then reports `Unavailable`) instead of answering. */
export const valueOrThrow = <A>(result: Result<CorruptRow, A>): A => {
  if (!result.ok) throw new Error(describeCorruptRow(result.error))
  return result.value
}
