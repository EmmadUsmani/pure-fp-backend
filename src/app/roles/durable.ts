import type { Workflow } from "@pure-fp-backend/framework"
import { checkout } from "../../modules/checkout/index.pure.ts"
import { cleanupProcessedRequests } from "../../modules/maintenance/index.pure.ts"
import { cleanupSchedule } from "../../modules/maintenance/index.ts"

/** Every workflow a worker runs. */
export const durableWorkflows: readonly Workflow[] = [checkout, cleanupProcessedRequests]

export { cleanupSchedule }

export const schedules = [cleanupSchedule]
