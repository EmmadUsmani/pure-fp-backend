import { defineRequest } from "@pure-fp-backend/framework"

/** Deletes the framework's request-dedup records created before the cutoff, and returns how many. */
export const CleanupProcessedRequests = defineRequest<{ readonly olderThanEpochMillis: number }, never, number>()(
  "maintenance/CleanupProcessedRequests",
)
