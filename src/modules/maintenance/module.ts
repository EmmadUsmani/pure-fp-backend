import { defineModule } from "@pure-fp-backend/framework/module"
import { dbMaintenance } from "./db.ts"
import { memoryMaintenance } from "./memory.ts"
import { cleanupSchedule } from "./schedule.ts"
import { cleanupProcessedRequests } from "./workflows.pure.ts"

export const maintenanceModule = defineModule({
  name: "maintenance",
  workflows: [cleanupProcessedRequests],
  schedules: [cleanupSchedule],
  handlers: { memory: () => memoryMaintenance(), db: ({ database }) => dbMaintenance(database) },
})
