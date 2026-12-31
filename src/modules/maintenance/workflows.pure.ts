import { call, defineWorkflow } from "@pure-fp-backend/framework"
import { CleanupProcessedRequests } from "./requests.pure.ts"

/** How long a request's dedup record is kept: longer than any client retries a request. */
export const PROCESSED_REQUEST_RETENTION_MILLIS = 7 * 24 * 60 * 60 * 1_000

/** The input is the schedule's logical tick, so a catch-up run after downtime cleans up as of its own date. */
export const cleanupProcessedRequests = defineWorkflow(
  { name: "maintenance.cleanupProcessedRequests", durability: "durable" },
  (input: { readonly epochMillis: number }) =>
    call(
      CleanupProcessedRequests.make({
        olderThanEpochMillis: input.epochMillis - PROCESSED_REQUEST_RETENTION_MILLIS,
      }),
    ),
)
