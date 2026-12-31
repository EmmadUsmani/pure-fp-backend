import { defineSchedule } from "@pure-fp-backend/framework/runtime"
import { cleanupProcessedRequests } from "./workflows.pure.ts"

/** Daily at 03:00 UTC; the run's input is its logical tick. */
export const cleanupSchedule = defineSchedule({
  name: "maintenance.cleanupProcessedRequests",
  cron: "0 3 * * *",
  timeZone: "UTC",
  workflow: cleanupProcessedRequests,
  input: ({ epochMillis }) => ({ epochMillis }),
})
