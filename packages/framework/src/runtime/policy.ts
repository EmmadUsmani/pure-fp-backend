/** How hard the runtime tries to get an answer for one request before reporting `Unavailable`. */
export type RetryPolicy = {
  /** Total attempts including the first; at least 1. */
  readonly maxAttempts: number
  /** Delay before the first retry; doubles for each further retry. */
  readonly baseDelayMillis: number
  /** Each attempt is abandoned (and its signal aborted) after this long. */
  readonly timeoutMillis: number
}

export const defaultPolicy: RetryPolicy = { maxAttempts: 3, baseDelayMillis: 50, timeoutMillis: 5000 }

/** Per-request-type overrides, merged over `defaultPolicy`. */
export type RetryPolicies = Readonly<Record<string, Partial<RetryPolicy>>>

export const policyFor = (policies: RetryPolicies | undefined, requestType: string): RetryPolicy => ({
  ...defaultPolicy,
  ...policies?.[requestType],
})
