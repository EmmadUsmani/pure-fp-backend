/** Exhaustiveness guard: a `switch` that misses a case fails to compile at the call site. */
export const assertNever = (value: never): never => {
  throw new Error(`Unhandled case: ${JSON.stringify(value)}`)
}
