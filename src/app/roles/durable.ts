import type { Workflow } from "@pure-fp-backend/framework"
import type { Schedule } from "@pure-fp-backend/framework/runtime"
import { cleanupSchedule } from "../../modules/maintenance/index.ts"
import { modules } from "../modules.ts"

/** Every workflow a worker runs. */
export const durableWorkflows: readonly Workflow[] = modules
  .flatMap((module) => module.workflows)
  .filter(({ durability }) => durability === "durable")

export { cleanupSchedule }

export const schedules: readonly Schedule[] = modules.flatMap((module) => module.schedules)
