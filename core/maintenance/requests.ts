import { defineRequest } from "../workflow/index.ts"

/** Deletes the framework's request-dedup records created before the cutoff, and returns how many. */
export const CleanupProcessedRequests = defineRequest<{ readonly olderThanEpochMillis: number }, never, number>()(
  "maintenance/CleanupProcessedRequests",
)
