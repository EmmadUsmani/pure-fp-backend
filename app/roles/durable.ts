import type { Workflow } from "@pure-fp-backend/framework"
import { checkout } from "../../core/checkout/index.ts"
import { cleanupProcessedRequests } from "../../core/maintenance/index.ts"
import { defineSchedule } from "@pure-fp-backend/framework/runtime"

/** Every workflow a worker runs. */
export const durableWorkflows: readonly Workflow[] = [checkout, cleanupProcessedRequests]

/** Daily at 03:00 UTC; the run's input is its logical tick. */
export const cleanupSchedule = defineSchedule({
  name: "maintenance.cleanupProcessedRequests",
  cron: "0 3 * * *",
  timeZone: "UTC",
  workflow: cleanupProcessedRequests,
  input: ({ epochMillis }) => ({ epochMillis }),
})

export const schedules = [cleanupSchedule]
