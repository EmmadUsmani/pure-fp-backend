/** What an injected fault does to one call. */
export type FaultKind =
  /** The call goes through untouched. */
  | "pass"
  /** The call rejects and the inner handler never ran: nothing changed. */
  | "rejectBefore"
  /** The inner handler ran and its effect stands, but the caller sees a rejection: applied, no answer. */
  | "rejectAfter"
  /** A save answers `VersionConflict` without changing anything, as if another writer won the race. */
  | "conflict"
  /** Time passes (the `stall` callback runs) before the call goes through, so a lease can expire under it. */
  | "stall"

/** The probability of each fault; what is left over passes. The rates of one call must not add up to more than 1. */
export type FaultRates = Readonly<Record<Exclude<FaultKind, "pass">, number>>

export const noFaults: FaultRates = { rejectBefore: 0, rejectAfter: 0, conflict: 0, stall: 0 }

/** A default for every call, with overrides for individual request types (or store methods). */
export type RateTable = {
  readonly default: Partial<FaultRates>
  readonly byName?: Readonly<Record<string, Partial<FaultRates>>>
}

/** Returns a number in [0, 1); the simulation's seeded generator, or any other. */
export type Random = () => number

export type FaultOptions = {
  readonly random: Random
  readonly rates: RateTable
  /** Faults are injected only while this is true. Defaults to always. */
  readonly enabled?: () => boolean
  /** What `stall` does: advance the simulation's clock. */
  readonly stall?: () => void
  /** Told about every injected fault, for a trace. */
  readonly onFault?: (name: string, kind: Exclude<FaultKind, "pass">) => void
}

const kinds = ["rejectBefore", "rejectAfter", "conflict", "stall"] as const

/** One roll of the dice per call: the first kind whose cumulative rate covers it, or `pass`. */
export const chooseFault = (name: string, { random, rates, enabled = () => true }: FaultOptions): FaultKind => {
  if (!enabled()) return "pass"
  const table: FaultRates = { ...noFaults, ...rates.default, ...rates.byName?.[name] }
  const roll = random()
  const chosen = kinds.reduce<{ readonly total: number; readonly kind: FaultKind }>(
    (state, kind) => {
      const total = state.total + table[kind]
      return state.kind === "pass" && roll < total ? { total, kind } : { ...state, total }
    },
    { total: 0, kind: "pass" },
  )
  return chosen.kind
}

export const injectedFault = (kind: FaultKind, name: string): Error => new Error(`injected fault: ${kind} ${name}`)
