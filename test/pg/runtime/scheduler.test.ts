import { describe } from "vitest"
import { pgWorkflowStore } from "../../../adapters/pg/index.ts"
import { schedulerSuite } from "../../app/runtime/schedulerSuite.ts"
import { useWorkflowDatabase } from "../workflowStore/support.ts"

const database = useWorkflowDatabase()

describe("scheduler over the Postgres store", () => {
  schedulerSuite(() => pgWorkflowStore(database))
})
